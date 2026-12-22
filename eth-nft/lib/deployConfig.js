import devAccounts from '../../config/devAccounts.js';

const { LOCAL_CHAIN_ID, assertNotDevAccount } = devAccounts;

/**
 * Tentukan penerima fee dan tolak konfigurasi berbahaya sebelum transaksi pertama dikirim.
 * Hanya chain lokal yang boleh memakai deployer sebagai penerima default.
 */
export function resolveFeeRecipient({ chainId, deployer, configured }) {
  if (/^0x0{40}$/.test(configured ?? '')) throw new Error('MARKETPLACE_FEE_RECIPIENT must not be the zero address');
  if (Number(chainId) === LOCAL_CHAIN_ID) return configured || deployer;
  if (!deployer) throw new Error('DEPLOYER_PRIVATE_KEY is required on a public chain');
  if (!/^0x[0-9a-fA-F]{40}$/.test(configured ?? '')) {
    throw new Error('MARKETPLACE_FEE_RECIPIENT must be set to an address on a public chain');
  }
  assertNotDevAccount(chainId, 'Deployer', deployer);
  assertNotDevAccount(chainId, 'MARKETPLACE_FEE_RECIPIENT', configured);
  return configured;
}
