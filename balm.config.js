import fs from 'node:fs';
import path from 'node:path';
import Vue from 'unplugin-vue/esbuild';
import { localWorkspace } from 'balm';

const rawPluginDir = (process.env.SPECLOOP_PLUGIN_DIR || '').trim();
const resolvedPluginDir = rawPluginDir ? path.resolve(process.cwd(), rawPluginDir) : '';
const pluginWebEntry =
  resolvedPluginDir && fs.existsSync(path.join(resolvedPluginDir, 'web/index.ts'))
    ? path.join(resolvedPluginDir, 'web/index.ts')
    : '';

function createExternalPluginResolver() {
  if (!pluginWebEntry) return null;
  const hostRoot = localWorkspace('.');
  const hostSrcRoot = localWorkspace('src/scripts');

  function resolveHostAlias(subpath) {
    const base = path.join(hostSrcRoot, subpath);
    const candidates = [base, `${base}.ts`, `${base}.vue`, `${base}.js`, path.join(base, 'index.ts')];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return base;
  }

  return {
    name: 'specloop-external-plugin',
    setup(build) {
      // Redirect active-web-plugin -> external plugin web/index.ts
      build.onResolve({ filter: /active-web-plugin(\.ts|\.js)?$/ }, () => ({
        path: pluginWebEntry,
      }));

      // Resolve @/* aliases cleanly even when imported from sibling external plugin directories
      build.onResolve({ filter: /^@\// }, (args) => ({
        path: resolveHostAlias(args.path.slice(2)),
      }));

      // Pin Vue ecosystem singletons from external plugin files to host's node_modules via native esbuild resolution
      build.onResolve({ filter: /^(vue|vue-router|pinia|lucide-vue-next)$/ }, (args) => {
        if (args.resolveDir && args.resolveDir.startsWith(resolvedPluginDir)) {
          return build.resolve(args.path, { resolveDir: hostRoot, kind: args.kind });
        }
        return null;
      });

      // Inject plugin CSS stylesheets cleanly without mutating host index.html or adding <style> in .vue
      build.onResolve({ filter: /\.css$/ }, (args) => {
        const abs = path.resolve(args.resolveDir, args.path);
        if (abs.startsWith(resolvedPluginDir) && fs.existsSync(abs)) {
          return { path: abs, namespace: 'sl-plugin-css' };
        }
        return null;
      });

      build.onLoad({ filter: /.*/, namespace: 'sl-plugin-css' }, (args) => {
        const css = fs.readFileSync(args.path, 'utf8');
        const styleId = `sl-plugin-css-${path.basename(args.path, '.css')}`;
        return {
          loader: 'js',
          contents: `
if (typeof document !== 'undefined') {
  let el = document.getElementById(${JSON.stringify(styleId)});
  if (!el) {
    el = document.createElement('style');
    el.id = ${JSON.stringify(styleId)};
    document.head.appendChild(el);
  }
  el.textContent = ${JSON.stringify(css)};
}
`,
        };
      });
    },
  };
}

const esbuildPlugins = [Vue()];
const externalPluginResolver = createExternalPluginResolver();
if (externalPluginResolver) {
  esbuildPlugins.unshift(externalPluginResolver);
}

const gaId = (process.env.BALM_HTML_ANALYTICS_GA || '').trim();
const customSrc = (process.env.BALM_HTML_ANALYTICS_SRC || '').trim();
const customSiteId = (process.env.BALM_HTML_ANALYTICS_SITE_ID || '').trim();
const analytics =
  gaId || (customSrc && customSiteId)
    ? {
        ...(gaId ? { google: gaId } : {}),
        ...(customSrc && customSiteId
          ? { custom: { src: customSrc, siteId: customSiteId } }
          : {}),
      }
    : undefined;

export default {
  config: {
    roots: {
      source: 'src',
      tmp: '.tmp',
      target: 'dist',
    },
    paths: {
      source: {
        html: '',
        css: 'styles',
        js: 'scripts',
        img: 'images',
        font: 'fonts',
      },
    },
    styles: {
      extname: 'scss',
    },
    scripts: {
      bundler: 'esbuild',
      entry: './src/scripts/main.ts',
      esbuildOptions: {
        plugins: esbuildPlugins,
        splitting: true,
        chunkNames: 'chunks/[name]-[hash]',
        define: {
          __VUE_OPTIONS_API__: 'false',
          __VUE_PROD_DEVTOOLS__: 'false',
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
        },
      },
    },
    alias: {
      '@': localWorkspace('src/scripts'),
    },
    server: {
      port: 8080,
      open: false,
      historyOptions: true,
      proxy: [
        {
          context: ['/api', '/uploads'],
          options: {
            target: 'http://127.0.0.1:3000',
            changeOrigin: true,
          },
        },
      ],
    },
    assets: {
      cache: true,
      options: {
        dontRenameFile: ['.html', 'chunks/*'],
      },
    },
    ...(analytics ? { html: { analytics } } : {}),
  },
};
