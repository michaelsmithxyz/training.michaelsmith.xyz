declare module 'cloudflare:workers' {
  interface ProvidedEnv extends Env {}
}

declare module '*.csv?raw' {
  const text: string;
  export default text;
}
