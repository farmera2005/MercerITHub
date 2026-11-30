import "dotenv/config";
import { testDatabaseUrl } from "./test-db-url";

process.env.DATABASE_URL = testDatabaseUrl();
process.env.APP_URL ??= "http://localhost:3000";
