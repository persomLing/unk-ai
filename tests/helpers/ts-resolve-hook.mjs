import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !context.parentURL?.startsWith('file:')
          || !(specifier.startsWith('./') || specifier.startsWith('../'))) {
        throw error;
      }

      const source = new URL(specifier, context.parentURL);
      if (!source.pathname.endsWith('.js') || error.url !== source.href || existsSync(source)) {
        throw error;
      }

      source.pathname = source.pathname.slice(0, -3) + '.ts';
      if (!statSync(source, { throwIfNoEntry: false })?.isFile()) throw error;
      return nextResolve(source.href, context);
    }
  },
});
