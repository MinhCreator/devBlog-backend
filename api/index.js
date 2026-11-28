import createApp from "../src/app.js";
import { assertAuthConfig } from "../src/config.js";

assertAuthConfig();

const app = createApp();
export default app;
