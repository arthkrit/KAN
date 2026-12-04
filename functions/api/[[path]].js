import { proxy } from '../../src/web/proxy.js';

export const onRequest = ({ request, env }) => proxy(request, env.API_ORIGIN);
