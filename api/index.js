// Vercel entry point: every /api request (and nothing else) is handled by the same plain
// node:http handler the local server uses. Static files come from public/ via Vercel's CDN.
import { handle } from '../server.js';

export const config = { maxDuration: 300 };

export default function handler(req, res) {
  return handle(req, res);
}
