import './config/local';
import { app } from './app';
import { ENV } from './config/env';

const server = app.listen(ENV.PORT, '127.0.0.1', () => {
  console.log(`Chandragiri API ready at http://127.0.0.1:${ENV.PORT}/api`);
});

process.on('SIGINT', () => server.close());
process.on('SIGTERM', () => server.close());
