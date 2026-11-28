declare module "saxon-js" {
  type TransformOptions = {
    stylesheetFileName?: string;
    stylesheetText?: string;
    sourceText?: string;
    sourceFileName?: string;
    destination?: "serialized" | "raw" | "document" | "application";
  };
  const SaxonJS: {
    transform(options: TransformOptions, mode: "sync"): { principalResult?: string };
    transform(options: TransformOptions, mode?: "async"): Promise<{ principalResult?: string }>;
  };
  export default SaxonJS;
}
