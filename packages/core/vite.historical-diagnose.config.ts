import {defineConfig}from'vite';import{fileURLToPath}from'node:url';import base from'./vite.historical-data.config.js';
export default defineConfig({...base,build:{...base.build,lib:{entry:fileURLToPath(new URL('./src/historical-data-diagnose.ts',import.meta.url)),formats:['es'],fileName:()=> 'historical-data-diagnose.mjs'}}});
