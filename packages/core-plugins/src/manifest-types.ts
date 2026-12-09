/** The built-in manifest's shape (residue C3-02; schema/manifest.json). */
export interface BuiltinRegistration {
  paths: string[];
  schema: string;
  roots: ('catalog' | 'user')[];
  idPattern?: string;
  identity?: string[];
  behaviors?: ('inherit' | 'flatten' | 'merge' | 'tickable' | 'annotatable')[];
}

export interface BuiltinManifest {
  $schema: string;
  schema: number;
  collections: Record<string, BuiltinRegistration>;
}
