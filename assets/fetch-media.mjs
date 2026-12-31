#!/usr/bin/env node
// Fetches a web image, sound or video for a render, from public addresses only. The address is checked when
// the connection is made, and again for each redirect. IASP_MEDIA_HOSTS (host:port, separated by commas) names
// servers on the local network that documents may use as well.
// src/embed-resources.ts imports it. resources.lua runs it with the URL on stdin; it prints the type on one
// line and then the bytes.
import { lookup } from "node:dns";
import { readFileSync, realpathSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { fileURLToPath } from "node:url";

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const notPublic = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) notPublic.addSubnet(net, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
// Teredo and 6to4 addresses hold an IPv4 address.
const tunnelV6 = new BlockList();
tunnelV6.addSubnet("2001::", 32, "ipv6");
tunnelV6.addSubnet("2002::", 16, "ipv6");

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !notPublic.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !tunnelV6.check(address, "ipv6");
}

function publicLookup(hostname, options, callback) {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(new Error("not a public address"));
    }
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });
}

function get(url, signal) {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const known = (process.env.IASP_MEDIA_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase());
  const trusted = known.includes(`${url.hostname}:${port}`);
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  // A numeric host is not looked up, so it is checked here.
  if (!trusted && isIP(literal) && !isPublicAddress(literal)) return Promise.reject(new Error("not a public address"));
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    request(url, { signal, agent: false, headers: { accept: "image/*,audio/*,video/*", "user-agent": "node" }, ...(trusted ? {} : { lookup: publicLookup }) }, done)
      .on("error", fail)
      .end();
  });
}

/** `{ type, bytes }`; throws when there is nothing to use. */
export async function fetchMedia(address, { timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!/^https?:$/.test(url.protocol)) throw new Error("not a web address");
    const res = await get(url, signal);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.destroy();
      url = new URL(res.headers.location, url);
      continue;
    }
    const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (res.statusCode !== 200 || !/^(?:image|audio|video)\/[\w.+-]+$/.test(type)) {
      res.destroy();
      throw new Error("no image, sound or video there");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > maxBytes) throw new Error("too large");
      chunks.push(chunk);
    }
    return { type, bytes: Buffer.concat(chunks) };
  }
  throw new Error("too many redirects");
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { type, bytes } = await fetchMedia(readFileSync(0, "utf8").trim());
    process.stdout.write(Buffer.concat([Buffer.from(`${type}\n`), bytes]));
  } catch {
    process.exitCode = 1;
  }
}
