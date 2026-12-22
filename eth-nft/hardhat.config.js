import hardhatEthers from '@nomicfoundation/hardhat-ethers';
import hardhatToolboxMochaEthers from '@nomicfoundation/hardhat-toolbox-mocha-ethers';

/** @type import('hardhat/config').HardhatUserConfig */
const config = {
  plugins: [hardhatEthers, hardhatToolboxMochaEthers],
  solidity: {
    version: '0.8.28',
    settings: {
      evmVersion: 'cancun',
      optimizer: { enabled: true, runs: 200 },
    },
  },
  paths: {
    sources: './contracts',
    tests: './test',
    cache: './cache-hardhat',
    artifacts: './artifacts',
  },
  networks: {
    hardhat: { type: 'edr-simulated', chainId: 1337 },
    // Dipakai oleh `npx hardhat node`. Key khusus tes, jangan pernah diisi dana asli.
    node: {
      type: 'edr-simulated',
      chainId: 1337,
      accounts: [
        {
          privateKey: '0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d',
          balance: '1000000000000000000000',
        },
        // Akun uji publik ganache -d #1..#3 (penjual, pembeli, penawar). Jangan pernah diisi dana asli.
        ...[
          '0x6cbed15c793ce57650b9877cf6fa156fbef513c4e6134f022a85b1ffdd59b2a1',
          '0x6370fd033278c143179d81c5526140625662b8daa446c22ee2d73db3707e620c',
          '0x646f1ce2fdad0e6deeeb5c7e8e5543bdde65e86029e2fd9fc169899c440a7913',
        ].map((privateKey) => ({ privateKey, balance: '1000000000000000000000' })),
      ],
    },
    local: { type: 'http', url: process.env.RPC_URL || 'http://127.0.0.1:8545', chainId: 1337 },
    // Hanya konfigurasi. Belum ada yang di-deploy ke jaringan publik.
    baseSepolia: {
      type: 'http',
      url: process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org',
      chainId: 84532,
      accounts: process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [],
    },
  },
};

export default config;
