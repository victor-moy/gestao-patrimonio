const nodeEnv = process.env.NODE_ENV ?? 'development';
const SEGREDO_DESENVOLVIMENTO = 'dev-secret';

// Em produção o segredo do JWT é obrigatório e precisa ser forte: sem isso
// qualquer um forjaria tokens (inclusive de Administrador). Falha cedo, no boot.
function segredoJwt() {
  const segredo = process.env.JWT_SECRET;
  if (nodeEnv === 'production') {
    if (!segredo || segredo === SEGREDO_DESENVOLVIMENTO || segredo.length < 32) {
      throw new Error('JWT_SECRET deve ser definido com pelo menos 32 caracteres em produção.');
    }
    return segredo;
  }
  return segredo ?? SEGREDO_DESENVOLVIMENTO;
}

// Origens autorizadas a chamar a API pelo navegador (CORS_ORIGINS, separadas por
// vírgula). Em produção o frontend fala com a API pelo mesmo domínio (Nginx em
// /api), então sem configuração nenhuma origem externa é aceita.
const corsOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// Login pelo Keycloak da Prefeitura (OpenID Connect). Em produção as cinco variáveis são obrigatórias e a API
// não inicia sem elas; fora de produção, sem elas o login institucional fica desligado.
// Ambiente de demonstração (ex.: banca do TCC): com DEMO_LOGIN_UNICO=true o login institucional fica desligado e
// a tela de entrada oferece um único acesso, como Operador com todas as permissões. Nunca ligar com dados reais.
const demoLoginUnico = process.env.DEMO_LOGIN_UNICO === 'true';
// Sem senha padrão: com a flag ligada a senha é obrigatória e a API falha cedo se faltar.
const demoLoginSenha = process.env.DEMO_LOGIN_SENHA ?? '';
if (demoLoginUnico && demoLoginSenha.length < 6) {
  throw new Error('Defina DEMO_LOGIN_SENHA (ao menos 6 caracteres) para usar DEMO_LOGIN_UNICO.');
}

function configuracaoOidc() {
  const oidc = {
    issuer: process.env.OIDC_ISSUER ?? '',
    clientId: process.env.OIDC_CLIENT_ID ?? '',
    clientSecret: process.env.OIDC_CLIENT_SECRET ?? '',
    redirectUri: process.env.OIDC_REDIRECT_URI ?? '',
    postLogoutUri: process.env.OIDC_POST_LOGOUT_URI ?? '',
  };
  const faltando = Object.entries(oidc)
    .filter(([, valor]) => !valor)
    .map(([chave]) => chave);
  if (nodeEnv === 'production' && faltando.length && !demoLoginUnico) {
    throw new Error(`Defina as variáveis do Keycloak em produção: ${faltando.map((c) => `OIDC_${c.replace(/[A-Z]/g, (l) => `_${l}`).toUpperCase()}`).join(', ')}.`);
  }
  return { ...oidc, ativo: faltando.length === 0 && !demoLoginUnico };
}

export const env = {
  port: Number(process.env.API_PORT ?? 3333),
  nodeEnv,
  jwtSecret: segredoJwt(),
  demoLoginUnico,
  demoLoginUsuario: (process.env.DEMO_LOGIN_USUARIO || 'demoday').trim().toLowerCase(),
  demoLoginSenha,
  oidc: configuracaoOidc(),
  corsOrigins,
  // Limites de frequência ficam desligados nos testes automatizados
  rateLimitAtivo: nodeEnv !== 'test',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '12h',
  smtp: {
    enabled: process.env.SMTP_ENABLED === 'true',
    host: process.env.SMTP_HOST ?? '',
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER ?? '',
    pass: process.env.SMTP_PASS ?? '',
    from: process.env.SMTP_FROM ?? 'SGP <sgp@joinville.sc.gov.br>',
  },
};
