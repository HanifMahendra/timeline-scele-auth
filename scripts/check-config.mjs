import { loadConfig } from '../src/config.js';

const config = loadConfig({
  APP_ENV: 'test',
  FIREBASE_PROJECT_ID: 'demo-scele-timeline',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  REQUIRE_FIRESTORE_EMULATOR: 'true',
  ALLOWED_ORIGINS: 'http://localhost:3001',
});
if (config.appEnv !== 'test' || config.firebaseProjectId !== 'demo-scele-timeline') {
  throw new Error('Safe configuration self-check failed.');
}
console.log('Configuration validation: ok (isolated test configuration).');
