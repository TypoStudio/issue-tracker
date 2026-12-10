const serverless = require("serverless-http");

let cachedApp;
let cachedHandler;

module.exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;

  if (!cachedApp) {
    cachedApp = require("./app");
    cachedHandler = serverless(cachedApp);
  }

  return cachedHandler(event, context);
};
