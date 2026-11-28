import swaggerUi from "swagger-ui-express";
import swaggerFile from "./swagger-output.json";
import { Router } from "express";
import fs from "fs/promises";
import { logger } from "../logger.js";
export async function createDoc() {
  // swagger configuration
  let swaggerDocument;
  try {
    // Read the file content as a string
    const swaggerContent = await fs.readFile(
      new URL("./swagger/swagger-output.json", import.meta.url),
      "utf8",
    );
    // Parse the JSON string into an object
    swaggerDocument = JSON.parse(swaggerContent);
  } catch (error) {
    logger.error({ err: error }, "failed to load swagger.json");
    // Handle error, e.g., exit or use a default empty object
    swaggerDocument = {};
  }
  //provide api route doc
  const docRouter = Router();
  docRouter.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerFile));
}
