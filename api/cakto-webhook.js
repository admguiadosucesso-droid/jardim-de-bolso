// Jardim Perene - Webhook da Cakto
// Recebe os eventos da Cakto, libera/revoga o acesso no Supabase Auth
// e envia o e-mail de acesso pelo Resend.
//
// Variáveis de ambiente (Vercel > Settings > Environment Variables):
//   SUPABASE_URL                -> https://lsqcwfwccaynowirccly.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY   -> chave service_role (secreta) do Supabase
//   RESEND_API_KEY              -> chave da API do Resend
//   CAKTO_WEBHOOK_SECRET        -> "Chave secreta" exibida no webhook da Cakto
//   DEFAULT_PASSWORD            -> senha padrão enviada ao comprador (ex.: jardim123)
//   EMAIL_FROM                  -> Jardim Perene <envio@infomakerdigital.com.br>
//   APP_URL                     -> https://jardimperene.vercel.app
//   EMAIL_REPLY_TO (opcional)   -> e-mail de suporte para respostas

const GRANT_EVENTS = new Set([
  'purchase_approved',
  'subscription_created',
  'subscription_renewed'
]);

const REVOKE_EVENTS = new Set([
  'refund',
  'chargeback',
  'subscription_canceled'
]);

const env = (k, d = '') => (process.env[k] || d).trim();

function cfg() {
  return {
    supabaseUrl: env('SUPABASE_URL', 'https://lsqcwfwccaynowirccly.supabase.co').replace(/\/$/, ''),
    serviceKey: env('SUPABASE_SERVICE_ROLE_KEY'),
    resendKey: env('RESEND_API_KEY'),
    secret: env('CAKTO_WEBHOOK_SECRET'),
    defaultPassword: env('DEFAULT_PASSWORD', 'jardim123'),
    from: env('EMAIL_FROM', 'Jardim Perene <envio@infomakerdigital.com.br>'),
    replyTo: env('EMAIL_REPLY_TO'),
    appUrl: env('APP_URL', 'https://jardimperene.vercel.app').replace(/\/$/, '')
  };
}

// ---------- Supabase Admin (GoTrue) ----------
function sbHeaders(c) {
  return {
    apikey: c.serviceKey,
    Authorization: `Bearer ${c.serviceKey}`,
    'Content-Type': 'application/json'
  };
}

async function findUserByEmail(c, email) {
  // Percorre a lista de usuários (escala bem para dezenas de milhares)
  for (let page = 1; page <= 200; page++) {
    const r = await fetch(`${c.supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=1000`, {
      headers: sbHeaders(c)
    });
    if (!r.ok) throw new Error(`Supabase list users ${r.status}: ${await r.text()}`);
    const body = await r.json();
    const users = body.users || [];
    const hit = users.find(u => (u.email || '').toLowerCase() === email);
    if (hit) return hit;
    if (users.length < 1000) return null;
  }
  return null;
}

async function createUser(c, { email, name, phone }) {
  const r = await fetch(`${c.supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: sbHeaders(c),
    body: JSON.stringify({
      email,
      password: c.defaultPassword,
      email_confirm: true,
      user_metadata: {
        full_name: name || '',
        display_name: name || email.split('@')[0],
        phone: phone || '',
        origem: 'cakto'
      }
    })
  });
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch (_) {}
  if (r.ok) return { user: data, created: true };
  const msg = `${data.msg || data.message || data.error_description || text}`.toLowerCase();
  if (r.status === 422 || msg.includes('already') || msg.includes('exists')) {
    return { user: null, created: false };
  }
  throw new Error(`Supabase create user ${r.status}: ${text}`);
}

async function updateUser(c, id, payload) {
  const r = await fetch(`${c.supabaseUrl}/auth/v1/admin/users/${id}`, {
    method: 'PUT',
    headers: sbHeaders(c),
    body: JSON.stringify(payload)
  });
  if (!r.ok) throw new Error(`Supabase update user ${r.status}: ${await r.text()}`);
  return r.json();
}

// Registro opcional dos eventos (tabela public.cakto_events). Falhas aqui não bloqueiam o fluxo.
async function logEvent(c, row) {
  try {
    await fetch(`${c.supabaseUrl}/rest/v1/cakto_events`, {
      method: 'POST',
      headers: { ...sbHeaders(c), Prefer: 'return=minimal' },
      body: JSON.stringify(row)
    });
  } catch (_) {}
}

async function alreadyProcessed(c, orderId, event) {
  if (!orderId) return false;
  try {
    const q = `${c.supabaseUrl}/rest/v1/cakto_events?select=id&order_id=eq.${encodeURIComponent(orderId)}&event=eq.${encodeURIComponent(event)}&status=eq.ok&limit=1`;
    const r = await fetch(q, { headers: sbHeaders(c) });
    if (!r.ok) return false;
    const rows = await r.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch (_) {
    return false;
  }
}

// ---------- E-mail (Resend) ----------
function esc(s) {
  return String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function accessEmailHtml({ name, email, password, appUrl, isNew }) {
  const first = esc((name || '').split(' ')[0] || 'jardineiro(a)');
  const passBlock = isNew
    ? `<tr><td style="padding:6px 0;color:#95d5b2;font-size:13px;">Senha</td></tr>
       <tr><td style="padding:0 0 4px;font-size:18px;font-weight:700;color:#ffffff;font-family:Menlo,Consolas,monospace;">${esc(password)}</td></tr>`
    : `<tr><td style="padding:6px 0;color:#95d5b2;font-size:13px;">Senha</td></tr>
       <tr><td style="padding:0 0 4px;font-size:15px;color:#ffffff;">Use a mesma senha que você já utiliza no app. Esqueceu? Toque em <b>"Esqueci a senha"</b> na tela de login.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Seu acesso ao Jardim Perene</title></head>
<body style="margin:0;padding:0;background:#0b1510;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b1510;padding:28px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#12241a;border:1px solid #1f3d2c;border-radius:16px;overflow:hidden;">
  <tr><td style="background:#1b4332;padding:26px 28px;text-align:center;">
    <div style="font-size:26px;font-weight:800;color:#d8f3dc;letter-spacing:.3px;">🌿 Jardim Perene</div>
    <div style="font-size:13px;color:#95d5b2;margin-top:6px;">Guia prático de jardinagem e paisagismo</div>
  </td></tr>
  <tr><td style="padding:28px;color:#e6efe9;font-size:15px;line-height:1.6;">
    <p style="margin:0 0 14px;font-size:18px;color:#ffffff;font-weight:700;">Olá, ${first}! Seu acesso está liberado 🎉</p>
    <p style="margin:0 0 18px;">Obrigado pela compra! Abaixo estão os dados para entrar no aplicativo:</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f1d15;border:1px solid #2d6a4f;border-radius:12px;padding:16px 18px;">
      <tr><td style="padding:0 0 6px;color:#95d5b2;font-size:13px;">E-mail de login</td></tr>
      <tr><td style="padding:0 0 12px;font-size:16px;font-weight:700;color:#ffffff;">${esc(email)}</td></tr>
      ${passBlock}
    </table>
    <p style="text-align:center;margin:26px 0 8px;">
      <a href="${esc(appUrl)}" style="display:inline-block;background:#52b788;color:#0b1510;text-decoration:none;font-weight:800;font-size:16px;padding:14px 30px;border-radius:12px;">Acessar o Jardim Perene</a>
    </p>
    <p style="margin:18px 0 0;font-size:13px;color:#a7c4b3;">
      💡 Depois de entrar, você pode trocar a senha em <b>Perfil → Minha conta → Alterar senha</b>.<br>
      📲 Dica: no celular, use "Adicionar à tela inicial" para instalar o app.
    </p>
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #1f3d2c;color:#6f8f7c;font-size:12px;text-align:center;">
    Se o botão não funcionar, copie e cole no navegador: ${esc(appUrl)}
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function accessEmailText({ name, email, password, appUrl, isNew }) {
  const first = (name || '').split(' ')[0] || 'jardineiro(a)';
  return [
    `Olá, ${first}! Seu acesso ao Jardim Perene está liberado.`,
    '',
    `Acesse: ${appUrl}`,
    `E-mail de login: ${email}`,
    isNew ? `Senha: ${password}` : 'Senha: use a mesma senha que você já utiliza no app (ou toque em "Esqueci a senha").',
    '',
    'Depois de entrar, você pode trocar a senha em Perfil > Minha conta > Alterar senha.'
  ].join('\n');
}

async function sendAccessEmail(c, { email, name, isNew, orderId }) {
  if (!c.resendKey) throw new Error('RESEND_API_KEY não configurada');
  const payload = {
    from: c.from,
    to: [email],
    subject: '🌿 Seu acesso ao Jardim Perene chegou!',
    html: accessEmailHtml({ name, email, password: c.defaultPassword, appUrl: c.appUrl, isNew }),
    text: accessEmailText({ name, email, password: c.defaultPassword, appUrl: c.appUrl, isNew })
  };
  if (c.replyTo) payload.reply_to = c.replyTo;
  const headers = {
    Authorization: `Bearer ${c.resendKey}`,
    'Content-Type': 'application/json'
  };
  if (orderId) headers['Idempotency-Key'] = `acesso-${orderId}`.slice(0, 256);
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Resend ${r.status}: ${text}`);
  return JSON.parse(text);
}

// ---------- Fluxos ----------
async function grantAccess(c, { email, name, phone, orderId }) {
  const created = await createUser(c, { email, name, phone });
  let user = created.user;
  let isNew = created.created;
  if (!isNew) {
    user = await findUserByEmail(c, email);
    if (!user) throw new Error('Usuário existe mas não foi encontrado na listagem');
    // Se a pessoa nunca entrou no app (ex.: e-mail anterior falhou), reenvia a senha padrão
    const neverSignedIn = !user.last_sign_in_at;
    // Reativa caso tenha sido bloqueado por reembolso/chargeback anterior
    await updateUser(c, user.id, {
      ban_duration: 'none',
      email_confirm: true,
      ...(neverSignedIn ? { password: c.defaultPassword } : {}),
      app_metadata: { ...(user.app_metadata || {}), acesso: 'ativo', cakto_order: orderId || null }
    });
    if (neverSignedIn) isNew = true;
  } else {
    await updateUser(c, user.id, {
      app_metadata: { ...(user.app_metadata || {}), acesso: 'ativo', cakto_order: orderId || null }
    });
  }
  const mail = await sendAccessEmail(c, { email, name, isNew, orderId });
  return { userId: user.id, isNew, emailId: mail.id };
}

async function revokeAccess(c, { email, event, orderId }) {
  const user = await findUserByEmail(c, email);
  if (!user) return { userId: null, revoked: false };
  await updateUser(c, user.id, {
    ban_duration: '876000h',
    app_metadata: { ...(user.app_metadata || {}), acesso: 'revogado', motivo: event, cakto_order: orderId || null }
  });
  return { userId: user.id, revoked: true };
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') {
    try { return Promise.resolve(JSON.parse(req.body)); } catch (_) { return Promise.resolve({}); }
  }
  return new Promise(resolve => {
    let raw = '';
    req.on('data', ch => { raw += ch; });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

module.exports = async function handler(req, res) {
  const c = cfg();

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      service: 'jardim-perene-cakto-webhook',
      configured: {
        supabase: Boolean(c.serviceKey),
        resend: Boolean(c.resendKey),
        secret: Boolean(c.secret)
      }
    });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Método não permitido' });
  }

  const body = await readBody(req);
  const event = String(body.event || '').trim();
  const data = body.data || {};
  const customer = data.customer || {};
  const email = String(customer.email || '').trim().toLowerCase();
  const name = String(customer.name || '').trim();
  const phone = String(customer.phone || '').trim();
  const orderId = String(data.id || data.refId || '').trim();

  if (c.secret && body.secret !== c.secret) {
    return res.status(401).json({ ok: false, error: 'Chave secreta inválida' });
  }
  if (!c.serviceKey) {
    return res.status(500).json({ ok: false, error: 'SUPABASE_SERVICE_ROLE_KEY não configurada' });
  }

  const baseLog = {
    event,
    order_id: orderId || null,
    email: email || null,
    customer_name: name || null,
    amount: data.amount != null ? Number(data.amount) : null,
    payload: { ...body, secret: undefined }
  };

  try {
    if (GRANT_EVENTS.has(event) || REVOKE_EVENTS.has(event)) {
      if (!email || !email.includes('@')) {
        await logEvent(c, { ...baseLog, status: 'erro', detail: 'E-mail do cliente ausente' });
        return res.status(200).json({ ok: false, ignored: true, reason: 'E-mail do cliente ausente' });
      }
      if (await alreadyProcessed(c, orderId, event)) {
        return res.status(200).json({ ok: true, duplicate: true });
      }
    }

    if (GRANT_EVENTS.has(event)) {
      const result = await grantAccess(c, { email, name, phone, orderId });
      await logEvent(c, { ...baseLog, status: 'ok', detail: JSON.stringify(result) });
      return res.status(200).json({ ok: true, action: 'acesso_liberado', ...result });
    }

    if (REVOKE_EVENTS.has(event)) {
      const result = await revokeAccess(c, { email, event, orderId });
      await logEvent(c, { ...baseLog, status: 'ok', detail: JSON.stringify(result) });
      return res.status(200).json({ ok: true, action: 'acesso_revogado', ...result });
    }

    // Demais eventos (pix_gerado, boleto_gerado, purchase_refused, checkout_abandonment, etc.)
    await logEvent(c, { ...baseLog, status: 'registrado', detail: null });
    return res.status(200).json({ ok: true, action: 'registrado', event });
  } catch (err) {
    const msg = String(err && err.message || err);
    // E-mail do cliente inválido/bloqueado: erro permanente, não adianta a Cakto reenviar
    if (/^Resend 422/.test(msg)) {
      await logEvent(c, { ...baseLog, status: 'erro_email', detail: msg.slice(0, 2000) });
      return res.status(200).json({ ok: false, action: 'acesso_criado_email_invalido' });
    }
    console.error('[cakto-webhook]', event, email, err);
    await logEvent(c, { ...baseLog, status: 'erro', detail: String(err && err.message || err).slice(0, 2000) });
    // 500 faz a Cakto tentar reenviar o evento
    return res.status(500).json({ ok: false, error: 'Falha ao processar o evento' });
  }
};
