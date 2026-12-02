import { createServer } from 'node:http';
import { createApp } from './src/app.js';
import { loadConfig } from './src/config.js';

function start() {
  const config = loadConfig();
  const address = config.mode === 'hosted' ? config.origin : `http://localhost:${config.port}`;
  const server = createServer(createApp(config));
  server.listen(config.port, config.host, () => console.log(`github-recap (${config.mode}) running at ${address}`));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
  }
}

try {
  start();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
