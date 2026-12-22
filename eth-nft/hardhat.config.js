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
      ],
    },
    local: { type: 'http', url: 'http://127.0.0.1:8545', chainId: 1337 },
  },
};

export default config;
