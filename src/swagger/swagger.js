import swaggerAutogen from "swagger-autogen";
import { config } from "../config.js";

const doc = {
  info: {
    title: "WMS Backend API",
    description:
      "Warehouse Management System authentication API. " +
      "Access tokens are JWT Bearer tokens; refresh tokens are rotated and " +
      "delivered in an HttpOnly SameSite cookie (`refreshToken`) scoped to /api/auth.",
    version: "1.0.0",
  },

  // host: config.isProduction ? undefined : `localhost:${config.port}`,
  basePath: "/",
  // schemes: config.isProduction ? ["https"] : ["http"],
  schemes: ["https", "http"],
  tags: [
    { name: "Auth", description: "Authentication & session management" },
    { name: "System", description: "Operational endpoints" },
  ],
  servers: [
    {
      url: "/",
      description: "dynamic url",
    },
  ],
  securityDefinitions: {
    bearerAuth: {
      type: "apiKey",
      name: "Authorization",
      in: "header",
      description:
        'Access token prefixed with "Bearer ", e.g. `Bearer <token>`.',
    },
  },
  definitions: {
    AuthUser: {
      type: "object",
      required: ["id", "email", "role", "isActive", "createdAt"],
      properties: {
        id: { type: "string", format: "uuid" },
        email: { type: "string" },
        firstName: { type: "string", nullable: true },
        lastName: { type: "string", nullable: true },
        role: { type: "string", enum: ["ADMIN", "MANAGER", "VIEWER"] },
        isActive: { type: "boolean" },
        createdAt: { type: "string", format: "date-time" },
      },
    },
    Session: {
      type: "object",
      required: ["user", "accessToken"],
      properties: {
        user: { $ref: "#/definitions/AuthUser" },
        accessToken: { type: "string" },
      },
    },
    MeResponse: {
      type: "object",
      required: ["user"],
      properties: { user: { $ref: "#/definitions/AuthUser" } },
    },
    RegisterRequest: {
      type: "object",
      required: ["email", "password"],
      properties: {
        email: { type: "string", format: "email", maxLength: 254 },
        password: { type: "string", minLength: 8, maxLength: 128 },
        firstName: { type: "string", nullable: true, maxLength: 100 },
        lastName: { type: "string", nullable: true, maxLength: 100 },
      },
    },
    CredentialsRequest: {
      type: "object",
      required: ["email", "password"],
      properties: {
        email: { type: "string", format: "email" },
        password: { type: "string" },
      },
    },
    RefreshRequest: {
      type: "object",
      properties: { refreshToken: { type: "string" } },
    },
    ValidationDetail: {
      type: "object",
      properties: {
        field: { type: "string" },
        message: { type: "string" },
      },
    },
    Error: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string" },
            message: { type: "string" },
            details: {
              type: "array",
              items: { $ref: "#/definitions/ValidationDetail" },
            },
          },
        },
      },
    },
  },
};

const outputFile = "./swagger-output.json";
const endpointsFiles = ["../app.js"];

swaggerAutogen()(outputFile, endpointsFiles, doc);
