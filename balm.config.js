import Vue from 'unplugin-vue/esbuild';
import { localWorkspace } from 'balm';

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
        plugins: [Vue()],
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
  },
};
