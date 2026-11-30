export declare function isVersion(version: string): boolean
export declare function pkgverOf(version: string): string
export declare function readVersions(root: string): { version: string; pkgver: string | null }
export declare function problemsOf(versions: { version: string; pkgver: string | null }, tag?: string): string[]
export declare function setVersion(root: string, version: string): void
