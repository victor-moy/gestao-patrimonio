import { FormEvent, useEffect, useState } from 'react';
import { API_URL, api, setToken } from '../api/client';
import { LogoSistema } from '../components/LogoSistema';
import { TelaCarregando } from '../components/TelaCarregando';
import { useAlertaNativo } from '../hooks/useAlertaNativo';
import { irParaLoginInstitucional, recarregarNoInicio } from '../utils/navegacao';
import './Login.css';

const URL_LOGIN = `${API_URL}/auth/oidc/login`;

// Sem sessão não há tela de login: o navegador segue direto ao Keycloak da Prefeitura, e enquanto isso fica só o
// carregando. Se o login falhou (o backend volta com ?erro=login, ou a sessão não pôde ser aberta), mostra o erro
// com a opção de tentar de novo, e não redireciona sozinho, para a falha não virar um ciclo.
// Exceção: no ambiente de demonstração (DEMO_LOGIN_UNICO no servidor) o Keycloak fica fora e a tela é o formulário
// de usuário e senha, que entra como Operador com todas as permissões.
export function Login({ falha = false }: { falha?: boolean }) {
  const falhou = falha || new URLSearchParams(window.location.search).get('erro') === 'login';
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    if (falhou) return;
    let ativo = true;
    async function verificarAmbiente() {
      // Se a pergunta falhar, vale o caminho normal (Keycloak)
      let ehDemo = false;
      try {
        ehDemo = (await api.get<{ loginDemo: boolean }>('/auth/config')).loginDemo;
      } catch {
        ehDemo = false;
      }
      if (!ativo) return;
      setDemo(ehDemo);
      if (!ehDemo) irParaLoginInstitucional(API_URL);
    }
    void verificarAmbiente();
    return () => {
      ativo = false;
    };
  }, [falhou]);

  if (demo) return <TelaDeLoginDemo />;
  if (!falhou) return <TelaCarregando />;

  return (
    <TelaCarregando alerta>
      <p className="tela-carregando-mensagem">Não foi possível entrar. Tente novamente em instantes.</p>
      <a className="btn btn-primary" href={URL_LOGIN}>
        Tentar novamente
      </a>
    </TelaCarregando>
  );
}

function TelaDeLoginDemo() {
  const [usuario, setUsuario] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  useAlertaNativo(erro, () => setErro(null));

  async function aoEnviar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setEnviando(true);
    try {
      const { token } = await api.post<{ token: string }>('/auth/demo/login', { usuario, senha });
      setToken(token);
      recarregarNoInicio();
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Erro ao fazer login.');
      setEnviando(false);
    }
  }

  return (
    <div className="login-page">
      <header className="login-topbar">
        <LogoSistema />
        <strong>Gestão Patrimonial</strong>
      </header>
      <main className="login-main">
        <section className="login-card" aria-label="Acesso ao sistema">
          <form className="login-body" onSubmit={aoEnviar}>
            <div className="login-form-header">
              <h1 className="login-titulo">Acessar sua conta</h1>
            </div>
            <div className="field">
              <label htmlFor="usuario">Usuário</label>
              <input
                id="usuario"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                placeholder="Seu usuário"
                value={usuario}
                onChange={(e) => setUsuario(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="senha">Senha</label>
              <input
                id="senha"
                type="password"
                placeholder="••••••••"
                value={senha}
                onChange={(e) => setSenha(e.target.value)}
                required
              />
            </div>
            <button className="btn btn-primary btn-block" type="submit" disabled={enviando}>
              {enviando ? 'Entrando...' : 'Entrar'}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
