const request = require('supertest');

/** Login SIWE lewat HTTP. Return JWT. */
async function signIn(app, account) {
  const challenge = await request(app).post('/api/auth/siwe/challenge').send({ address: account.address });
  const { nonce, message } = challenge.body;
  const signature = await account.signMessage({ message });
  const res = await request(app).post('/api/auth/siwe/verify').send({ nonce, signature });
  if (res.status !== 200) throw new Error(`Sign-in failed: ${res.status} ${res.text}`);
  return res.body.token;
}

module.exports = { signIn };
