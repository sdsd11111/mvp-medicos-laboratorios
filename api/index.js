const { createApp } = require('../server');
const { createMysqlStore } = require('../database-mysql');

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const store = process.env.MYSQL_HOST
        ? await createMysqlStore({
            host: process.env.MYSQL_HOST,
            port: process.env.MYSQL_PORT,
            user: process.env.MYSQL_USER,
            password: process.env.MYSQL_PASSWORD,
            database: process.env.MYSQL_DATABASE,
          })
        : null;
      return createApp({ store }).app;
    })();
  }
  return appPromise;
}

module.exports = async (req, res) => {
  const app = await getApp();
  return app(req, res);
};
