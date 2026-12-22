// Layanan upload IPFS via Pinata.
//
// Aktif hanya jika PINATA_JWT di-set di .env. Tanpa itu, fungsi mengembalikan
// null dan pemanggil harus fallback ke penyimpanan lokal (uploads/ & metadata/).
//
// Env yang didukung:
//   PINATA_JWT      — JWT Pinata (wajib untuk mengaktifkan IPFS)
//   PINATA_GATEWAY  — gateway publik, default https://gateway.pinata.cloud

const PINATA_API = 'https://api.pinata.cloud';
const GATEWAY = process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud';

const isConfigured = () => Boolean(process.env.PINATA_JWT);

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

const isLocalUrl = (url) => {
  try {
    return LOCAL_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
};

/**
 * Tolak start bila file hanya akan tersimpan di disk padahal API atau chain tidak lokal:
 * token URI bersifat permanen dan harus bisa dibuka semua orang.
 */
function assertStorageConfig(env = process.env) {
  if (env.PINATA_JWT) return;
  const rpcUrl = env.RPC_URL || env.GANACHE_RPC_URL || 'http://127.0.0.1:8545';
  if (env.NODE_ENV !== 'production' && isLocalUrl(env.PROJECT_URL) && isLocalUrl(rpcUrl)) return;
  throw new Error(
    'PINATA_JWT is required outside local development. Local disk storage is only allowed when ' +
      'PROJECT_URL and RPC_URL both point to localhost and NODE_ENV is not "production".'
  );
}

function headers() {
  return {
    Authorization: `Bearer ${process.env.PINATA_JWT}`,
  };
}

// URI permanen di chain adalah ipfs://CID. Gateway hanya untuk ditampilkan dan boleh berganti.
const toHttpUrl = (uri) => (uri?.startsWith('ipfs://') ? `${GATEWAY}/ipfs/${uri.slice(7)}` : uri);

/**
 * Upload file (Buffer) ke IPFS. Return { cid, url } atau null jika tidak dikonfigurasi.
 */
async function pinFile(buffer, filename) {
  if (!isConfigured()) return null;

  const form = new FormData();
  form.append('file', new Blob([buffer]), filename);
  const res = await fetch(`${PINATA_API}/pinning/pinFileToIPFS`, {
    method: 'POST',
    headers: headers(),
    body: form,
  });
  if (!res.ok) {
    throw new Error(`Pinata pinFile failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return { cid: data.IpfsHash, url: `ipfs://${data.IpfsHash}` };
}

/**
 * Upload objek JSON metadata ke IPFS. Return { cid, url } atau null jika tidak dikonfigurasi.
 */
async function pinJSON(metadata) {
  if (!isConfigured()) return null;

  const res = await fetch(`${PINATA_API}/pinning/pinJSONToIPFS`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ pinataContent: metadata }),
  });
  if (!res.ok) {
    throw new Error(`Pinata pinJSON failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return { cid: data.IpfsHash, url: `ipfs://${data.IpfsHash}` };
}

module.exports = { assertStorageConfig, isConfigured, pinFile, pinJSON, toHttpUrl };
