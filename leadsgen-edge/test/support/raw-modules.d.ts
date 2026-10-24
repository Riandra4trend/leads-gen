// Vite serves `?raw` imports as strings (fixtures, statements.sql). This file must stay a script, not a
// module, or TypeScript treats the wildcard declaration as an augmentation.
declare module '*?raw' {
  const content: string
  export default content
}
