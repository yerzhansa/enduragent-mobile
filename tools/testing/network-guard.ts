import net from "node:net";

import { afterEach, expect } from "vitest";

const INSTALLED = Symbol.for("enduragent.test.networkGuard");
const LOOPBACK_ADDRESS = /^127\.\d+\.\d+\.\d+$/u;
const PORT_ONLY = /^\d+$/u;

const blocked: Array<string> = [];

export function isLoopback(host: string): boolean {
  const name = host.replaceAll(/^\[|\]$/gu, "").toLowerCase();
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    name === "::ffff:127.0.0.1" ||
    LOOPBACK_ADDRESS.test(name)
  );
}

export function destinationHost(args: ReadonlyArray<unknown>): string | undefined {
  const first: unknown = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) {
    if ("path" in first && typeof first.path === "string" && first.path !== "") {
      return undefined;
    }
    return "host" in first && typeof first.host === "string" ? first.host : "localhost";
  }
  if (typeof first === "string" && !PORT_ONLY.test(first)) {
    return undefined;
  }
  return typeof args[1] === "string" ? args[1] : "localhost";
}

export function takeBlockedHosts(): Array<string> {
  return blocked.splice(0);
}

function refuse(host: string): Error {
  blocked.push(host);
  return Object.assign(
    new Error(`network guard refused ${host}: tests must not reach real hosts`),
    {
      code: "ECONNREFUSED",
    },
  );
}

type Connect = (this: net.Socket, ...args: Array<unknown>) => net.Socket;

function isConnect(value: unknown): value is Connect {
  return typeof value === "function";
}

function addressOf(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return "href" in input ? input.href : input.url;
}

function install(): void {
  const connect: unknown = Object.getOwnPropertyDescriptor(net.Socket.prototype, "connect")?.value;
  if (!isConnect(connect)) {
    throw new TypeError("net.Socket.prototype.connect is missing");
  }

  Object.defineProperty(net.Socket.prototype, "connect", {
    configurable: true,
    value: function guardedConnect(this: net.Socket, ...args: Array<unknown>): net.Socket {
      const host = destinationHost(args);
      if (host === undefined || isLoopback(host)) {
        return connect.call(this, ...args);
      }
      const error = refuse(host);
      process.nextTick(() => this.destroy(error));
      return this;
    },
    writable: true,
  });

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = URL.parse(addressOf(input));
    if (url !== null && !isLoopback(url.hostname)) {
      throw refuse(url.hostname);
    }
    return realFetch(input, init);
  };
}

if (!(INSTALLED in globalThis)) {
  Object.defineProperty(globalThis, INSTALLED, { value: true });
  install();
}

afterEach(() => {
  expect(takeBlockedHosts(), "hosts this test tried to reach").toStrictEqual([]);
});
