export interface CatalogIdentity {
    name: string;
    externalModelName?: string;
    displayName?: string;
}
export declare const slugPart: (value: string) => string;
export declare function legacyModelSlug(model: CatalogIdentity): string;
/** An always-available routing alias tied to the saved model, including its effort settings. */
export declare function localModelSlug(model: CatalogIdentity): string;
export declare function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string;
export declare function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean;
export declare function fallbackModelDisplayName(model: CatalogIdentity): string;
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export declare function catalogDisplayNames(models: CatalogIdentity[], upstream?: unknown): Map<string, string>;
export interface CatalogEntry {
    slug: string;
    mapEntry: Record<string, unknown>;
    listEntry: Record<string, unknown>;
    model?: CatalogIdentity & {
        reasoningEffort?: string;
        copyFrom?: string;
    };
}
export type NativeModelRole = 'orchestrator' | 'executor';
export interface OrchestratorRoleIds {
    orchestrators: string[];
    executors: string[];
}
/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching any other flag or order.
 */
export declare function mergeOrchestratorModelRoles(upstream: unknown, roles: OrchestratorRoleIds): {
    changed: boolean;
    payload: unknown;
};
export interface EffortGroupableModel extends CatalogIdentity {
    reasoningEffort?: string;
    copyFrom?: string;
}
export interface EffortVariantGroup<T> {
    baseDisplayName: string;
    baseSlug: string;
    variants: {
        effort: string;
        effortDisplayName: string;
        variantSlug: string;
        item: T;
        model: EffortGroupableModel;
        fallbackLabel: string;
        nameBase: string;
    }[];
}
/**
 * Resolve grouped effort-variant slug aliases (`variantSlug` and default `baseSlug`) purely from
 * the local configured model list so request matching matches catalog emission regardless of upstream state.
 */
export declare function resolveGroupedCatalogVariants<T extends EffortGroupableModel>(models: T[]): Map<string, T>;
/**
 * Legacy fallback slugs when a prior session cached double-prefixed `custom-custom-*` IDs
 * generated from `models/custom/...`.
 */
export declare function legacyDoubleCustomSlugs(model: EffortGroupableModel): string[];
/** Preserve native metadata while advertising only configured custom models in every response shape. */
export declare function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[]): Record<string, unknown>;
//# sourceMappingURL=modelCatalog.d.ts.map