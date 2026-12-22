process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL ??= 'silent';
// MONGO_TEST_URL is a server URL without a database (CI: a MongoDB service container).
// Tests always use their own database, so they never touch a dev one.
const server = (process.env.MONGO_TEST_URL ?? 'mongodb://127.0.0.1:27017').replace(/\/+$/, '');
process.env.MONGO_URI = `${server}/VoyaGo-Ride-test`;
