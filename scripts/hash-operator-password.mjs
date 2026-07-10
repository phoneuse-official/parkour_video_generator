#!/usr/bin/env node
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { stdin, stdout } from "node:process";

stdout.write("Operator password: ");
stdin.setRawMode?.(true);
stdin.resume();
stdin.setEncoding("utf8");
let password = "";
for await (const chunk of stdin) {
  if (chunk === "\u0003") process.exit(130);
  if (chunk === "\r" || chunk === "\n") break;
  if (chunk === "\u007f") {
    password = password.slice(0, -1);
    continue;
  }
  password += chunk;
}
stdin.setRawMode?.(false);
stdout.write("\n");
if (password.length < 12) {
  throw new Error("Use at least 12 characters.");
}
const iterations = 210_000;
const salt = randomBytes(16);
const digest = pbkdf2Sync(password, salt, iterations, 32, "sha256");
const encode = (value) => value.toString("base64url");
stdout.write(`pbkdf2-sha256$${iterations}$${encode(salt)}$${encode(digest)}\n`);
