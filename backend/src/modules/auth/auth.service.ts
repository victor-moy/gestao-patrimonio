import { createHash, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { Perfil, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { AppError } from '../../errors/AppError';
import { permissoesValidas, TODAS_PERMISSOES } from '../../lib/permissoes';
import type { AuthPayload, ImpersonadoPor } from '../../middlewares/auth';
import { registrarAuditoria } from '../../services/auditoria.service';
import type { IdentidadeKeycloak } from './oidc.service';

type UsuarioComUnidade = Prisma.UsuarioGetPayload<{ include: { unidade: true; prestador: true } }>;

// Só o Operador tem permissões; nos demais perfis o campo é ignorado
function permissoesDoUsuario(usuario: { perfil: Perfil; permissoes: string[] }) {
  return usuario.perfil === Perfil.OPERADOR ? permissoesValidas(usuario.permissoes) : [];
}

function gerarSessao(usuario: UsuarioComUnidade, impersonadoPor?: ImpersonadoPor) {
  const token = jwt.sign(
    {
      nome: usuario.nome,
      perfil: usuario.perfil,
      unidadeId: usuario.unidadeId,
      prestadorId: usuario.prestadorId,
      permissoes: permissoesDoUsuario(usuario),
      ...(impersonadoPor ? { impersonadoPor } : {}),
    },
    env.jwtSecret,
    { subject: usuario.id, expiresIn: env.jwtExpiresIn } as jwt.SignOptions,
  );
  return {
    token,
    usuario: {
      id: usuario.id,
      nome: usuario.nome,
      email: usuario.email,
      matricula: usuario.matricula,
      perfil: usuario.perfil,
      unidadeId: usuario.unidadeId,
      unidadeNome: usuario.unidade?.nome ?? null,
      prestadorId: usuario.prestadorId,
      prestadorNome: usuario.prestador?.nome ?? null,
      permissoes: permissoesDoUsuario(usuario),
    },
  };
}

// Primeiro login pelo Keycloak vincula a conta ao `sub` (identificador fixo). Quem já existia no SGP é encontrado pelo
// e-mail e mantém perfil e unidade; quem é novo entra como SEM_ACESSO até um Administrador atribuir o perfil.
export async function entrarPeloKeycloak(identidade: IdentidadeKeycloak) {
  const incluir = { unidade: true, prestador: true } as const;
  let usuario = await prisma.usuario.findUnique({ where: { keycloakSub: identidade.sub }, include: incluir });

  if (!usuario) {
    const porEmail = await prisma.usuario.findFirst({
      where: { email: { equals: identidade.email, mode: 'insensitive' } },
      include: incluir,
    });
    if (porEmail?.keycloakSub) {
      // O e-mail já pertence a outra identidade do Keycloak: não rouba a conta.
      throw new AppError('Este e-mail já está vinculado a outra conta institucional.', 403);
    }
    if (porEmail) {
      // Cadastro prévio (só e-mail e perfil) tem a matrícula igual ao e-mail: nome e matrícula reais vêm do Keycloak
      const dadosReais =
        porEmail.matricula === porEmail.email
          ? { nome: identidade.nome, matricula: await matriculaLivre(identidade) }
          : {};
      // Condição na gravação: se outro login vinculou no meio do caminho, nada é sobrescrito
      const { count } = await prisma.usuario.updateMany({
        where: { id: porEmail.id, keycloakSub: null },
        data: { keycloakSub: identidade.sub, ...dadosReais },
      });
      if (count === 0) throw new AppError('Não foi possível vincular a conta. Tente novamente.', 409);
      usuario = { ...porEmail, keycloakSub: identidade.sub, ...dadosReais };
      await registrarAuditoria({
        usuarioId: porEmail.id,
        acao: 'VINCULAR_KEYCLOAK',
        entidade: 'usuario',
        entidadeId: porEmail.id,
      });
    } else {
      usuario = await criarUsuarioSemAcesso(identidade, incluir);
    }
  }

  if (!usuario.ativo) throw new AppError('Usuário desativado. Procure o administrador do sistema.', 403);
  return gerarSessao(usuario);
}

// A matrícula é única; o login do AD serve, e o `sub` garante um valor livre se ele já estiver em uso
async function matriculaLivre(identidade: IdentidadeKeycloak) {
  const candidata = identidade.usuario ?? `kc-${identidade.sub}`;
  const emUso = await prisma.usuario.findUnique({ where: { matricula: candidata }, select: { id: true } });
  return emUso ? `kc-${identidade.sub}` : candidata;
}

async function criarUsuarioSemAcesso(
  identidade: IdentidadeKeycloak,
  incluir: { unidade: true; prestador: true },
) {
  const usuario = await prisma.usuario.create({
    data: {
      nome: identidade.nome,
      email: identidade.email,
      matricula: await matriculaLivre(identidade),
      perfil: Perfil.SEM_ACESSO,
      keycloakSub: identidade.sub,
    },
    include: incluir,
  });
  await registrarAuditoria({
    usuarioId: usuario.id,
    acao: 'CRIAR_USUARIO_KEYCLOAK',
    entidade: 'usuario',
    entidadeId: usuario.id,
    dadosDepois: { email: usuario.email, perfil: usuario.perfil },
  });
  return usuario;
}

// "Entrar como": qualquer usuário autenticado pode assumir um usuário ativo marcado como "usuário de teste"
// (Configurações › Usuários). Decisão temporária, válida enquanto o sistema só tem dados de teste; remova ou
// restrinja ao Administrador antes de entrar com dados reais (ver AGENTS.md).

// Lista enxuta (sem e-mail nem matrícula) dos usuários ativos em que o ator pode entrar, para o menu do usuário.
// O próprio ator entra na lista (`proprio`), primeiro, para quem está dentro de outro usuário poder voltar à sua conta.
export async function listarImpersonaveis(ator: AuthPayload) {
  const idDoAtor = ator.impersonadoPor?.id ?? ator.sub;
  const usuarios = await prisma.usuario.findMany({
    // Só as contas de teste, mais a do próprio ator (para quem está dentro de outro usuário poder voltar)
    where: { ativo: true, OR: [{ usuarioTeste: true }, { id: idDoAtor }] },
    select: {
      id: true,
      nome: true,
      perfil: true,
      unidade: { select: { nome: true } },
      prestador: { select: { nome: true } },
    },
    orderBy: { nome: 'asc' },
  });
  const lista = usuarios.map(({ unidade, prestador, ...u }) => ({
    ...u,
    proprio: u.id === idDoAtor,
    unidadeNome: unidade?.nome ?? null,
    prestadorNome: prestador?.nome ?? null,
  }));
  return [...lista.filter((u) => u.proprio), ...lista.filter((u) => !u.proprio)];
}

// A sessão gerada é em nome do usuário alvo e guarda quem entrou de verdade (o primeiro da cadeia, mesmo que
// a troca parta de um usuário já assumido). Voltar à própria conta devolve uma sessão normal.
export async function impersonar(usuarioId: string, ator: AuthPayload) {
  const usuario = await prisma.usuario.findUnique({
    where: { id: usuarioId },
    include: { unidade: true, prestador: true },
  });
  if (!usuario || !usuario.ativo) {
    throw new AppError('Usuário não encontrado ou inativo.', 404);
  }
  const original: ImpersonadoPor = ator.impersonadoPor ?? {
    id: ator.sub,
    nome: ator.nome,
    perfil: ator.perfil,
  };
  if (usuario.id === original.id) return gerarSessao(usuario);
  // Só se entra em conta marcada como de teste (a lista já esconde as outras; aqui vale para chamadas diretas)
  if (!usuario.usuarioTeste) {
    throw new AppError('Este usuário não é de teste: só é possível entrar como usuários de teste.', 403);
  }
  return gerarSessao(usuario, original);
}

// Login único da demonstração (DEMO_LOGIN_UNICO): usuário e senha vindos do ambiente do servidor, e uma conta fixa de
// Operador com todas as permissões, criada na primeira entrada e reativada/atualizada nas seguintes. Marcada como
// "Usuário de teste" para o "Entrar como" funcionar.
const hash = (valor: string) => createHash('sha256').update(valor).digest();

// A conta no banco é sempre a mesma; o que se digita na tela é o usuário (DEMO_LOGIN_USUARIO), não um e-mail.
const EMAIL_CONTA_DEMO = 'demo@sgp.local';

export async function entrarNaDemonstracao(usuarioDigitado: string, senha: string) {
  if (!env.demoLoginUnico) throw new AppError('Não encontrado.', 404);
  // Compara os dois sempre (tempo constante), para não revelar qual deles errou
  const usuarioOk = timingSafeEqual(hash(usuarioDigitado.trim().toLowerCase()), hash(env.demoLoginUsuario));
  const senhaOk = timingSafeEqual(hash(senha), hash(env.demoLoginSenha));
  if (!usuarioOk || !senhaOk) throw new AppError('Usuário ou senha incorretos.', 401);
  const dados = {
    nome: 'Demonstração',
    perfil: Perfil.OPERADOR,
    ativo: true,
    usuarioTeste: true,
    permissoes: [...TODAS_PERMISSOES],
  };
  const usuario = await prisma.usuario.upsert({
    where: { email: EMAIL_CONTA_DEMO },
    update: dados,
    create: { ...dados, email: EMAIL_CONTA_DEMO, matricula: 'demo' },
    include: { unidade: true, prestador: true },
  });
  await registrarAuditoria({
    usuarioId: usuario.id,
    acao: 'LOGIN_DEMONSTRACAO',
    entidade: 'usuario',
    entidadeId: usuario.id,
  });
  return gerarSessao(usuario);
}
