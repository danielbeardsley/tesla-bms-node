/**
 * Import this before anything else.
 *
 * Loading modules is most of our startup time, and we can't answer the inverter
 * until it's done. This caches the compiled code on disk between runs. It lives
 * next to storage.json because the default (the system temp dir) can be wiped
 * on restart.
 */
import * as nodeModule from 'node:module';
import * as path from 'node:path';

// Not available before node 22.1
nodeModule.enableCompileCache?.(path.resolve('./.compile-cache'));
