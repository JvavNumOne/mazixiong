import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT, jwtVerify } from 'jose';
import { grantSignup, SIGNUP_POINTS } from './points.mjs';
import * as oidc from 'openid-client';
import { digest, HttpError, transaction } from './database.mjs';
import { recordActivity } from './activity.mjs';

const SESSION = 'leafdraft_session';
const lifetime = 7 * 24 * 3600;
const scryptAsync = promisify(scrypt);
const hashOptions = { N: 65536, r: 8, p: 2, maxmem: 80 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const token = () => randomBytes(32).toString('base64url');
const cookies = header => Object.fromEntries((header || '').split(';').flatMap(part => {
  const separator = part.indexOf('=');
  return separator < 0 ? [] : [[part.slice(0, separator).trim(), part.slice(separator + 1).trim()]];
}));

function cookie(name, value, seconds, secure) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
}

export function installAuth(app, pool, env) {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:5173').origin;
  const secure = origin.startsWith('https:');
  const development = env.LEAFDRAFT_DEV_LOGIN === '1';
  if (development && (env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))) {
    throw new Error('开发登录只能用于本机。');
  }
  if (env.NODE_ENV === 'production' && !secure) throw new Error('线上启动需要 HTTPS APP_ORIGIN。');
  const configuredSecret = env.LEAFDRAFT_JWT_SECRET;
  if (configuredSecret && Buffer.byteLength(configuredSecret) < 32 || env.NODE_ENV === 'production' && !configuredSecret) {
    throw new Error('线上需要至少 32 字节的 LEAFDRAFT_JWT_SECRET。');
  }
  const jwtKey = configuredSecret ? Buffer.from(configuredSecret) : randomBytes(32);
  const issuer = origin;
  const audience = 'leafdraft-api';
  const oidcEnabled = Boolean(secure && env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET);
  if (development && (!env.LEAFDRAFT_DEV_PASSWORD || env.LEAFDRAFT_DEV_PASSWORD.length < 12)) throw new Error('开发登录需要至少 12 个字符的密码。');
  const callback = `${origin}/api/v1/auth/callback`;
  let configuration;
  const discovery = () => configuration ||= oidc.discovery(new URL(env.OIDC_ISSUER), env.OIDC_CLIENT_ID, env.OIDC_CLIENT_SECRET)
    .catch(error => { configuration = undefined; throw error; });
  const pending = new Map();
  const attempts = new Map();
  const sweep = map => { for (const [key, value] of map) if (value.expires < Date.now()) map.delete(key); };
  let activeHashes = 0;
  async function derive(password, salt) {
    if (activeHashes >= 3) throw new HttpError(429, '登录请求较多，请稍后重试。');
    activeHashes++;
    try { return await scryptAsync(password, salt, 64, hashOptions); }
    finally { activeHashes--; }
  }
  function rateLimit(key, limit) {
    sweep(attempts);
    const attempt = attempts.get(key) || { count: 0, expires: Date.now() + 60_000 };
    if (++attempt.count > limit) throw new HttpError(429, '请求过于频繁，请稍后重试。');
    attempts.set(key, attempt);
  }
  async function lookup(request) {
    const bearer = request.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
    const value = bearer || cookies(request.headers.cookie)[SESSION];
    if (!value || value.length > 2048) return null;
    let payload;
    try {
      ({ payload } = await jwtVerify(value, jwtKey, {
        algorithms: ['HS256'], issuer, audience, typ: 'JWT', requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      }));
    } catch { return null; }
    if (!/^[a-f0-9-]{36}$/.test(payload.sub) || !/^[a-f0-9-]{36}$/.test(payload.jti)) return null;
    const user = (await pool.query(`SELECT users.id,users.username,users.email,users.is_admin AS "isAdmin",
        users.is_super_admin AS "isSuperAdmin",workspaces.id AS workspace
      FROM sessions JOIN users ON users.id=sessions.user_id JOIN workspaces ON workspaces.user_id=users.id
      WHERE token_hash=$1 AND users.id=$2 AND users.disabled_at IS NULL AND expires_at>now()`, [digest(payload.jti), payload.sub])).rows[0];
    return user ? { ...user, session: payload.jti } : null;
  }
  async function session(client, user, created = false, status = 200) {
    // Serialize issuance with role changes, disabling and forced sign-out.
    const enabled = await client.query('SELECT 1 FROM users WHERE id=$1 AND disabled_at IS NULL FOR UPDATE', [user]);
    if (!enabled.rowCount) throw new HttpError(403, '该账号已停用，请联系管理员。');
    const id = randomUUID();
    await client.query('DELETE FROM sessions WHERE user_id=$1 AND expires_at<=now()', [user]);
    await client.query("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '7 days')", [digest(id), user]);
    await recordActivity(client, user, 'account', created ? '注册账号' : '登录账号', { status });
    return new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuer(issuer).setAudience(audience)
      .setSubject(user).setJti(id).setIssuedAt().setExpirationTime('7d').sign(jwtKey);
  }
  function signedIn(reply, accessToken) {
    reply.header('set-cookie', cookie(SESSION, accessToken, lifetime, secure));
    return { accessToken, tokenType: 'Bearer', expiresIn: lifetime };
  }
  async function externalLogin(reply, identity, email) {
    const value = await transaction(pool, null, async client => {
      const { id } = (await client.query(`INSERT INTO users(id,identity,email) VALUES($1,$2,$3)
        ON CONFLICT (identity) DO UPDATE SET email=excluded.email RETURNING id`, [randomUUID(), identity, email])).rows[0];
      reply.request.loginTarget = id;
      const created = (await client.query('INSERT INTO workspaces(id,user_id) VALUES($1,$2) ON CONFLICT (user_id) DO NOTHING RETURNING id', [randomUUID(), id])).rows[0];
      if (created) await grantSignup(client, created.id);
      return session(client, id, Boolean(created));
    });
    return signedIn(reply, value);
  }

  const publicRoutes = new Set([
    '/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/development', '/api/v1/auth/callback', '/api/v1/session',
  ]);
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    // The two gateway POST handlers authenticate the original signed message.
    if (request.routeOptions.config?.paymentNotification === true) return;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
        (request.headers.origin ? request.headers.origin !== origin : !request.headers.authorization)) {
      throw new HttpError(403, '请求来源不匹配。');
    }
    request.user = await lookup(request);
    const path = request.url.split('?')[0];
    if (!request.user && !publicRoutes.has(path)) throw new HttpError(401, '请先登录码字熊。');
    if (request.routeOptions.url?.startsWith('/api/v1/admin/') && !request.user?.isAdmin)
      throw new HttpError(403, '仅管理员可以访问后台。');
  });

  app.get('/api/v1/session', async request => ({
    online: true, authenticated: Boolean(request.user), loginMethod: 'password', oidcEnabled, signupPoints: Number(SIGNUP_POINTS),
    user: request.user && { id: request.user.id, isAdmin: request.user.isAdmin, isSuperAdmin: request.user.isSuperAdmin,
      username: request.user.username, email: request.user.email, workspace: request.user.workspace },
  }));

  app.post('/api/v1/auth/register', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    rateLimit(`register/${request.ip}`, 8);
    const username = normalizedUsername(request.body?.username);
    const password = request.body?.password;
    if (!username) throw new HttpError(400, '账号须为 3–32 个字母、数字、汉字或下划线。');
    if (typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password) > 256) {
      throw new HttpError(400, '密码至少 8 个字符，最长 256 字节。');
    }
    const salt = randomBytes(16);
    const hash = await derive(password, salt);
    const value = await transaction(pool, null, async client => {
      const user = randomUUID();
      const workspace = randomUUID();
      const inserted = await client.query(`INSERT INTO users(id,identity,username,password_hash)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [user, `password:${username}`, username, `${salt.toString('base64url')}.${hash.toString('base64url')}`]);
      if (!inserted.rowCount) throw new HttpError(409, '该账号已被注册。');
      await client.query('INSERT INTO workspaces(id,user_id) VALUES($1,$2)', [workspace, user]);
      await grantSignup(client, workspace);
      return session(client, user, true, 201);
    });
    return reply.code(201).send(signedIn(reply, value));
  });

  app.post('/api/v1/auth/login', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const username = normalizedUsername(request.body?.username);
    const password = request.body?.password;
    rateLimit(`login-ip/${request.ip}`, 60);
    rateLimit(`login/${username || '-'}`, 12);
    if (!username || typeof password !== 'string' || Buffer.byteLength(password) > 256) throw new HttpError(401, '账号或密码不正确。');
    const user = (await pool.query('SELECT id,password_hash FROM users WHERE lower(username)=$1', [username])).rows[0];
    request.loginTarget = user?.id;
    const [salt, hash] = user?.password_hash?.split('.') || [];
    const expected = hash ? Buffer.from(hash, 'base64url') : Buffer.alloc(64);
    const actual = await derive(password, salt ? Buffer.from(salt, 'base64url') : dummySalt);
    if (!timingSafeEqual(actual, expected) || !user?.password_hash) throw new HttpError(401, '账号或密码不正确。');
    const value = await transaction(pool, null, client => session(client, user.id));
    return signedIn(reply, value);
  });

  app.post('/api/v1/auth/development', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    if (!development) throw new HttpError(404, '此登录方式不可用。');
    rateLimit(`development/${request.ip}`, 12);
    const email = String(request.body?.email || '').trim().toLowerCase();
    const password = String(request.body?.password || '');
    if (!/^[^\s@]{1,80}@[^\s@]{1,150}$/.test(email) ||
        !timingSafeEqual(Buffer.from(digest(password)), Buffer.from(digest(env.LEAFDRAFT_DEV_PASSWORD)))) {
      throw new HttpError(401, '邮箱或开发密码错误。');
    }
    return externalLogin(reply, `local:${email}`, email);
  });

  app.get('/api/v1/auth/login', async (_request, reply) => {
    if (!oidcEnabled) throw new HttpError(404, '此登录方式不可用。');
    sweep(pending);
    if (pending.size >= 1000) throw new HttpError(429, '登录请求过多，请稍后再试。');
    const state = token();
    const verifier = oidc.randomPKCECodeVerifier();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    const nonce = oidc.randomNonce();
    pending.set(state, { verifier, nonce, expires: Date.now() + 300_000 });
    const target = oidc.buildAuthorizationUrl(await discovery(), {
      redirect_uri: callback, scope: 'openid email', code_challenge: challenge, code_challenge_method: 'S256', state, nonce,
    });
    return reply.header('set-cookie', cookie('leafdraft_oidc', state, 300, secure)).redirect(target.href);
  });

  app.get('/api/v1/auth/callback', async (request, reply) => {
    if (!oidcEnabled) throw new HttpError(404, '此登录方式不可用。');
    const state = cookies(request.headers.cookie).leafdraft_oidc;
    const challenge = pending.get(state);
    pending.delete(state);
    if (!challenge || challenge.expires < Date.now()) throw new HttpError(401, '登录已过期，请重新登录。');
    const callbackRequest = new URL(callback);
    callbackRequest.search = new URL(request.url, origin).search;
    let claims;
    try {
      const tokens = await oidc.authorizationCodeGrant(await discovery(), callbackRequest, {
        pkceCodeVerifier: challenge.verifier, expectedState: state, expectedNonce: challenge.nonce, idTokenExpected: true,
      });
      claims = tokens.claims();
    } catch {
      throw new HttpError(401, '登录验证失败，请重试。');
    }
    if (!claims?.iss || !claims.sub || typeof claims.email !== 'string' || claims.email_verified !== true) {
      throw new HttpError(401, '账户需要经过验证的邮箱。');
    }
    const allow = (env.OIDC_ALLOWED_EMAILS || '').toLowerCase().split(',').map(item => item.trim()).filter(Boolean);
    if (allow.length && !allow.includes(claims.email.toLowerCase())) throw new HttpError(403, '这个邮箱未获邀测权限。');
    await externalLogin(reply, jsonIdentity(claims.iss, claims.sub), claims.email);
    return reply.redirect('/');
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await transaction(pool, null, async client => {
      await client.query('DELETE FROM sessions WHERE token_hash=$1', [digest(request.user.session)]);
      await recordActivity(client, request.user.id, 'account', '退出登录');
    });
    reply.header('set-cookie', cookie(SESSION, '', 0, secure));
    return { ok: true };
  });
}

function jsonIdentity(issuer, subject) {
  return JSON.stringify([issuer, subject]);
}

function normalizedUsername(input) {
  if (typeof input !== 'string' || input.length > 128) return '';
  const username = input.normalize('NFKC').trim().toLowerCase();
  return /^[a-z0-9_\p{Script=Han}]{3,32}$/u.test(username) ? username : '';
}
