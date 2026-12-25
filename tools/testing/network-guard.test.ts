import { readFileSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { destinationHost, isLoopback, takeBlockedHosts } from "./network-guard.ts";

test("isLoopback accepts only this machine", () => {
  expect(isLoopback("localhost")).toBe(true);
  expect(isLoopback("api.localhost")).toBe(true);
  expect(isLoopback("127.0.0.1")).toBe(true);
  expect(isLoopback("[::1]")).toBe(true);
  expect(isLoopback("intervals.icu")).toBe(false);
  expect(isLoopback("127.0.0.1.example")).toBe(false);
});

test("destinationHost reads the host from every connect form", () => {
  expect(destinationHost([{ host: "real.example", port: 443 }])).toBe("real.example");
  expect(destinationHost([{ port: 8080 }])).toBe("localhost");
  expect(destinationHost([443, "real.example"])).toBe("real.example");
  expect(destinationHost([[{ host: "real.example" }]])).toBe("real.example");
  expect(destinationHost([{ path: "/tmp/socket" }])).toBeUndefined();
  expect(destinationHost(["/tmp/socket"])).toBeUndefined();
});

test("fetch to a real host is refused and recorded", async () => {
  await expect(fetch("https://real.example/api")).rejects.toThrow("network guard refused");
  expect(takeBlockedHosts()).toStrictEqual(["real.example"]);
});

test("a socket to a real host is refused and recorded", async () => {
  const code = await new Promise<unknown>((resolve) => {
    const socket = net.connect({ host: "real.example", port: 443 });
    socket.on("error", (error) => resolve("code" in error ? error.code : undefined));
  });
  expect(code).toBe("ECONNREFUSED");
  expect(takeBlockedHosts()).toStrictEqual(["real.example"]);
});

test("a socket to this machine is still allowed", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const connected = await new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  expect(connected).toBe(true);
  expect(takeBlockedHosts()).toStrictEqual([]);
});

test("every test run loads the guard", () => {
  const config = readFileSync(
    fileURLToPath(new URL("../../vitest.config.ts", import.meta.url)),
    "utf8",
  );
  expect(config).toContain('setupFiles: ["tools/testing/network-guard.ts"]');
});
