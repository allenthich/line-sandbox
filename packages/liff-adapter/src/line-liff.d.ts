// The optional peer dependency, typed by the subset this adapter calls.
declare module "@line/liff" {
  const liff: import("./types.ts").LiveLiff;
  export default liff;
}
