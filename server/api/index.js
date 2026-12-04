// Vercel function: every path is rewritten here (see vercel.json); req.url keeps the original path.
import { createHandler } from '../src/vercel.js';

export default createHandler(process.env);
