import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export class TokenStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  async readToken() {
    try {
      const data = JSON.parse(await readFile(this.filePath, "utf8"));
      return data.token || null;
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async writeToken(token) {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    // The sync and the MCP endpoint may use the file at the same time, so
    // readers must never see a partial write.
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(
        temporaryPath,
        JSON.stringify({ token, updatedAt: new Date().toISOString() }, null, 2),
        { encoding: "utf8", mode: 0o600, flag: "wx" }
      );
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}
