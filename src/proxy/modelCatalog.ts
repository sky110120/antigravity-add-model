import { createHash } from 'node:crypto';

export interface CatalogIdentity {
  name: string;
  externalModelName?: string;
  displayName?: string;
}
export const slugPart = (value: string) =>
  value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
export function legacyModelSlug(model: CatalogIdentity): string {
  return 'custom-' + slugPart(model.externalModelName || model.name);
}
/** An always-available routing alias tied to the saved model, including its effort settings. */
export function localModelSlug(model: CatalogIdentity): string {
  return `custom-${slugPart(model.name)}-${createHash('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
export function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string {
  const legacy = legacyModelSlug(model);
  return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
    !models.some((item) => item.name !== model.name && localModelSlug(item) === legacy)
    ? legacy
    : localModelSlug(model);
}
export function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean {
  const id = value.replace(/^models\//, '');
  return id === localModelSlug(model) || id === catalogModelSlug(model, models);
}

export function fallbackModelDisplayName(model: CatalogIdentity): string {
  const display = typeof model.displayName === 'string' ? model.displayName.trim() : '';
  if (display) return display;
  const external = typeof model.externalModelName === 'string' ? model.externalModelName.trim() : '';
  if (external) return external;
  return (
    String(model.name || '')
      .replace(/^models\//, '')
      .trim() || String(model.name || '')
  );
}

/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export function catalogDisplayNames(models: CatalogIdentity[], upstream: unknown = {}): Map<string, string> {
  const used = new Set<string>();
  if (upstream && typeof upstream === 'object') {
    for (const key of ['models', 'availableModels', 'available_models']) {
      const collection = (upstream as Record<string, unknown>)[key];
      if (!collection || typeof collection !== 'object') continue;
      for (const entry of Object.values(collection)) {
        if (typeof entry?.displayName === 'string') used.add(entry.displayName);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const model of models) {
    const label = fallbackModelDisplayName(model);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const base = fallbackModelDisplayName(model);
    let label = base;
    if (counts.get(base)! > 1 || used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')})`;
    let suffix = 2;
    while (used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
    used.add(label);
    labels.set(model.name, label);
  }
  return labels;
}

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
export function mergeOrchestratorModelRoles(
  upstream: unknown,
  roles: OrchestratorRoleIds,
): { changed: boolean; payload: unknown } {
  if (!roles.orchestrators.length && !roles.executors.length) return { changed: false, payload: upstream };
  if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
    return { changed: false, payload: upstream };
  }
  const root = upstream as Record<string, unknown>;
  if (!Array.isArray(root.flags)) return { changed: false, payload: upstream };

  const flagIndex = root.flags.findIndex(
    (entry) =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).name === 'orchestrator-model-roles',
  );
  if (flagIndex < 0) return { changed: false, payload: upstream };

  const flag = root.flags[flagIndex] as Record<string, unknown>;
  const valueKey =
    typeof flag.stringValue === 'string'
      ? 'stringValue'
      : typeof flag.string_value === 'string'
        ? 'string_value'
        : null;
  if (!valueKey) return { changed: false, payload: upstream };

  let decoded: unknown;
  try {
    decoded = JSON.parse(flag[valueKey] as string);
  } catch {
    return { changed: false, payload: upstream };
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return { changed: false, payload: upstream };
  }
  const roleMap = decoded as Record<string, unknown>;
  if (!Array.isArray(roleMap.orchestrators) || !Array.isArray(roleMap.executors)) {
    return { changed: false, payload: upstream };
  }

  const appendUnique = (existing: unknown[], additions: string[]) => {
    const seen = new Set(existing);
    const next = [...existing];
    let added = false;
    for (const id of additions) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
      added = true;
    }
    return { next, added };
  };

  const orchestrators = appendUnique(roleMap.orchestrators, roles.orchestrators);
  const executors = appendUnique(roleMap.executors, roles.executors);
  if (!orchestrators.added && !executors.added) return { changed: false, payload: upstream };

  const updatedFlag = {
    ...flag,
    [valueKey]: JSON.stringify({
      ...roleMap,
      orchestrators: orchestrators.next,
      executors: executors.next,
    }),
  };
  return {
    changed: true,
    payload: {
      ...root,
      flags: root.flags.map((entry, index) => (index === flagIndex ? updatedFlag : entry)),
    },
  };
}

const EFFORT_LABEL_RE = /^(.*?)\s*\((low|medium|high|xhigh|minimal|none|max)\)$/i;
const EFFORT_NAME_RE = /^(.*?)-(low|medium|high|xhigh|minimal|none|max)$/i;

export interface EffortGroupableModel extends CatalogIdentity {
  reasoningEffort?: string;
  copyFrom?: string;
}

interface ParsedEffortVariant<T> {
  item: T;
  model: EffortGroupableModel;
  effort: string;
  effortDisplayName: string;
  rawBaseName: string;
  fallbackLabel: string;
  nameBase: string;
  preferredBaseSlug: string;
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

function formatEffortDisplayName(effort: string): string {
  if (effort === 'xhigh') return 'XHigh';
  if (effort === 'minimal') return 'Minimal';
  if (effort === 'max') return 'Max';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

function stripCustomModelPathPrefix(value: string): string {
  return value.replace(/^(?:models\/)?(?:custom\/)?/i, '');
}

function parseEffortVariant<T>(
  item: T,
  model: EffortGroupableModel | undefined,
  fallbackLabel = '',
): ParsedEffortVariant<T> | undefined {
  const effectiveModel: EffortGroupableModel = model || { name: fallbackLabel, displayName: fallbackLabel };
  const rawDisplay =
    (typeof effectiveModel.displayName === 'string' ? effectiveModel.displayName.trim() : '') || fallbackLabel;
  const labelMatch = rawDisplay.match(EFFORT_LABEL_RE);
  const cleanName = stripCustomModelPathPrefix(effectiveModel.name || '');
  const nameMatch = cleanName.match(EFFORT_NAME_RE);
  const effort = (
    (typeof effectiveModel.reasoningEffort === 'string' ? effectiveModel.reasoningEffort.trim() : '') ||
    labelMatch?.[2] ||
    nameMatch?.[2] ||
    ''
  ).toLowerCase();
  const rawBaseName = labelMatch
    ? labelMatch[1].trim()
    : nameMatch
      ? nameMatch[1].trim()
      : (typeof effectiveModel.externalModelName === 'string' ? effectiveModel.externalModelName : '').trim();
  if (!effort || !rawBaseName) return undefined;
  const baseSlug = 'custom-' + (slugPart(stripCustomModelPathPrefix(rawBaseName)) || 'model');
  return {
    item,
    model: effectiveModel,
    effort,
    effortDisplayName: formatEffortDisplayName(effort),
    rawBaseName,
    fallbackLabel,
    nameBase: nameMatch ? nameMatch[1].trim() : cleanName,
    preferredBaseSlug: baseSlug,
  };
}

function groupEffortVariants<T>(parsed: ParsedEffortVariant<T>[]): EffortVariantGroup<T>[] {
  const byPreferred = new Map<string, ParsedEffortVariant<T>[]>();
  for (const variant of parsed) {
    const bucket = byPreferred.get(variant.preferredBaseSlug);
    if (bucket) bucket.push(variant);
    else byPreferred.set(variant.preferredBaseSlug, [variant]);
  }

  const usedSlugs = new Set<string>();
  const groups: EffortVariantGroup<T>[] = [];

  const finalizeBucket = (baseSlug: string, variants: ParsedEffortVariant<T>[]) => {
    if (variants.length < 2) return;
    usedSlugs.add(baseSlug);
    groups.push({
      baseDisplayName: variants[0].rawBaseName,
      baseSlug,
      variants: variants.map((v) => ({
        effort: v.effort,
        effortDisplayName: v.effortDisplayName,
        variantSlug: `${baseSlug}-${v.effort}`,
        item: v.item,
        model: v.model,
        fallbackLabel: v.fallbackLabel,
        nameBase: v.nameBase,
      })),
    });
  };

  for (const [preferredBaseSlug, bucket] of byPreferred) {
    const efforts = new Set<string>();
    let hasDuplicateEffort = false;
    for (const v of bucket) {
      if (efforts.has(v.effort)) {
        hasDuplicateEffort = true;
        break;
      }
      efforts.add(v.effort);
    }
    if (!hasDuplicateEffort) {
      if (bucket.length >= 2 && !usedSlugs.has(preferredBaseSlug)) {
        finalizeBucket(preferredBaseSlug, bucket);
        continue;
      }
    }

    // Multiple distinct providers/models share the same display base name; split deterministically by model.name base.
    const subBuckets = new Map<string, ParsedEffortVariant<T>[]>();
    for (const v of bucket) {
      const key = v.nameBase || v.model.name || preferredBaseSlug;
      const list = subBuckets.get(key);
      if (list) list.push(v);
      else subBuckets.set(key, [v]);
    }
    const orderedKeys = [...subBuckets.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of orderedKeys) {
      const sub = subBuckets.get(key)!;
      if (sub.length < 2) continue;
      let slug = preferredBaseSlug;
      if (usedSlugs.has(slug)) {
        const namedSlug = 'custom-' + (slugPart(key) || 'model');
        slug = usedSlugs.has(namedSlug) ? preferredBaseSlug : namedSlug;
      }
      let suffix = 2;
      while (usedSlugs.has(slug)) slug = `${preferredBaseSlug}-${suffix++}`;
      finalizeBucket(slug, sub);
    }
  }

  return groups;
}

/**
 * Resolve grouped effort-variant slug aliases (`variantSlug` and default `baseSlug`) purely from
 * the local configured model list so request matching matches catalog emission regardless of upstream state.
 */
export function resolveGroupedCatalogVariants<T extends EffortGroupableModel>(models: T[]): Map<string, T> {
  const parsed: ParsedEffortVariant<T>[] = [];
  for (const model of models) {
    const item = parseEffortVariant(model, model, model.displayName || '');
    if (item) parsed.push(item);
  }
  const activeGroups = groupEffortVariants(parsed);
  const aliases = new Map<string, T>();
  for (const group of activeGroups) {
    const defaultVariant =
      group.variants.find((v) => v.effort === 'high') ||
      group.variants.find((v) => v.effort === 'medium') ||
      group.variants[0];
    aliases.set(group.baseSlug, defaultVariant.item);
    for (const v of group.variants) {
      aliases.set(v.variantSlug, v.item);
    }
  }
  return aliases;
}

/**
 * Legacy fallback slugs when a prior session cached double-prefixed `custom-custom-*` IDs
 * generated from `models/custom/...`.
 */
export function legacyDoubleCustomSlugs(model: EffortGroupableModel): string[] {
  const name = (model.name || '').trim();
  if (!/^models\/custom\//i.test(name)) return [];
  const fullSlug = 'custom-' + slugPart(name);
  const match = name.replace(/^models\//i, '').match(EFFORT_NAME_RE);
  if (!match) return [fullSlug];
  const effort = (model.reasoningEffort || match[2] || '').toLowerCase();
  const baseSlug = 'custom-' + slugPart(match[1]);
  return effort === 'high' || !effort
    ? [fullSlug, `${baseSlug}-${effort}`, baseSlug]
    : [fullSlug, `${baseSlug}-${effort}`];
}

function collectUsedDisplayLabels(upstream: unknown): Set<string> {
  const used = new Set<string>();
  if (!upstream || typeof upstream !== 'object') return used;
  const root = upstream as Record<string, unknown>;
  for (const key of ['models', 'availableModels', 'available_models', 'groupedModels', 'grouped_models']) {
    const collection = root[key];
    if (!collection || typeof collection !== 'object') continue;
    const entries = Array.isArray(collection) ? collection : Object.values(collection);
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).displayName === 'string') {
        used.add((entry as Record<string, unknown>).displayName as string);
      }
    }
  }
  return used;
}

/** Preserve native metadata while advertising only configured custom models in every response shape. */
export function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[]): Record<string, unknown> {
  const result: Record<string, unknown> =
    upstream && typeof upstream === 'object' && !Array.isArray(upstream)
      ? { ...(upstream as Record<string, unknown>) }
      : {};

  const parsedVariants: ParsedEffortVariant<CatalogEntry>[] = [];
  for (const entry of entries) {
    const fallbackLabel =
      (typeof entry.mapEntry?.displayName === 'string' ? entry.mapEntry.displayName : '') ||
      (typeof entry.listEntry?.displayName === 'string' ? entry.listEntry.displayName : '') ||
      entry.model?.displayName ||
      '';
    const parsed = parseEffortVariant(entry, entry.model, fallbackLabel);
    if (parsed) parsedVariants.push(parsed);
  }

  const activeGroupsList = groupEffortVariants(parsedVariants);
  const entryGroupMap = new Map<CatalogEntry, { baseSlug: string; variantSlug: string }>();
  for (const group of activeGroupsList) {
    for (const v of group.variants) {
      entryGroupMap.set(v.item, { baseSlug: group.baseSlug, variantSlug: v.variantSlug });
    }
  }

  const usedGroupLabels = collectUsedDisplayLabels(upstream);
  for (const entry of entries) {
    if (entryGroupMap.has(entry)) continue;
    const label =
      (typeof entry.mapEntry?.displayName === 'string' ? entry.mapEntry.displayName : '') ||
      (typeof entry.listEntry?.displayName === 'string' ? entry.listEntry.displayName : '');
    if (label) usedGroupLabels.add(label);
  }

  // Build extra grouped_models and top-level IDs
  const customGroupedModels: Record<string, unknown> = {};
  const extraEntries: CatalogEntry[] = [];
  const topLevelIds: string[] = [];

  for (const group of activeGroupsList) {
    const baseSlug = group.baseSlug;
    const rawBaseName = group.baseDisplayName;
    const variantCollided = group.variants.some(
      (v) =>
        typeof v.model.displayName === 'string' &&
        v.model.displayName.trim() !== '' &&
        v.fallbackLabel !== '' &&
        v.fallbackLabel !== v.model.displayName.trim(),
    );
    let groupDisplayName = rawBaseName;
    if (usedGroupLabels.has(groupDisplayName) || variantCollided) {
      groupDisplayName = `${rawBaseName} (Custom)`;
      if (usedGroupLabels.has(groupDisplayName) && group.variants[0]?.nameBase) {
        groupDisplayName = `${rawBaseName} (${group.variants[0].nameBase})`;
      }
      let suffix = 2;
      while (usedGroupLabels.has(groupDisplayName)) {
        groupDisplayName = `${rawBaseName} (Custom #${suffix++})`;
      }
    }
    usedGroupLabels.add(groupDisplayName);

    // Sort variants: high/xhigh first so that the default option picked by the UI is high
    const effortOrder = ['xhigh', 'high', 'medium', 'low', 'minimal', 'none'];
    const sortedVariants = [...group.variants].sort((a, b) => {
      const ia = effortOrder.indexOf(a.effort);
      const ib = effortOrder.indexOf(b.effort);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    // In grouped_models / groupedModels, supportedThinkingLevels is ordered low -> high
    const thinkingLevelsOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const sortedThinkingLevels = [...group.variants].sort((a, b) => {
      const ia = thinkingLevelsOrder.indexOf(a.effort);
      const ib = thinkingLevelsOrder.indexOf(b.effort);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    customGroupedModels[baseSlug] = {
      displayName: groupDisplayName,
      // protojson maps snake_case and camelCase spellings below to ONE field;
      // emitting both makes the language server fail with a duplicate field
      // parse error on supported_thinking_levels. Keep camelCase only.
      supportedThinkingLevels: sortedThinkingLevels.map((v) => ({
        thinkingSuffix: v.effort,
        thinkingDisplayName: v.effortDisplayName,
      })),
    };

    // The variants MUST be in topLevelIds (agentModelSorts.modelIds) so that language_server
    // registers them in clientModelConfigs with modelId `${baseSlug}-${effort}`.
    // The frontend's w7c will automatically deduplicate them into a single row using groupedModels.
    for (const v of sortedVariants) {
      topLevelIds.push(v.variantSlug);
    }

    // Pick default variant (prefer high -> medium -> low -> first)
    const defaultVariant =
      group.variants.find((v) => v.effort === 'high') ||
      group.variants.find((v) => v.effort === 'medium') ||
      group.variants[0];

    // Base model entry
    extraEntries.push({
      slug: baseSlug,
      model: defaultVariant.item.model,
      mapEntry: { ...defaultVariant.item.mapEntry, displayName: groupDisplayName },
      listEntry: { ...defaultVariant.item.listEntry, name: 'models/' + baseSlug, displayName: groupDisplayName },
    });

    // Variant entries under baseSlug-effort
    for (const v of group.variants) {
      extraEntries.push({
        slug: v.variantSlug,
        model: v.item.model,
        mapEntry: { ...v.item.mapEntry, displayName: `${groupDisplayName} (${v.effort})` },
        listEntry: {
          ...v.item.listEntry,
          name: 'models/' + v.variantSlug,
          displayName: `${groupDisplayName} (${v.effort})`,
        },
      });
    }
  }

  for (const entry of entries) {
    if (!entryGroupMap.has(entry)) {
      topLevelIds.push(entry.slug);
    }
  }

  const dedupedBySlug = new Map<string, CatalogEntry>();
  for (const entry of [...entries, ...extraEntries]) {
    dedupedBySlug.set(entry.slug, entry);
  }
  const allEntries = [...dedupedBySlug.values()];

  let merged = false;
  for (const key of ['models', 'availableModels', 'available_models']) {
    const value = result[key];
    if (Array.isArray(value)) {
      const customNames = new Set(allEntries.map((entry) => entry.listEntry.name));
      result[key] = [
        ...allEntries.map((entry) => ({ ...entry.listEntry })),
        ...value.filter((item) => !customNames.has(item?.name)),
      ];
      merged = true;
    } else if (value && typeof value === 'object') {
      result[key] = {
        ...(value as Record<string, unknown>),
        ...Object.fromEntries(allEntries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
      };
      merged = true;
    }
  }
  if (!merged) result.models = Object.fromEntries(allEntries.map((entry) => [entry.slug, { ...entry.mapEntry }]));

  if (Object.keys(customGroupedModels).length > 0) {
    const upstreamGrouped = (
      result.grouped_models && typeof result.grouped_models === 'object' && !Array.isArray(result.grouped_models)
        ? result.grouped_models
        : result.groupedModels && typeof result.groupedModels === 'object' && !Array.isArray(result.groupedModels)
          ? result.groupedModels
          : {}
    ) as Record<string, unknown>;
    // grouped_models and groupedModels are one proto field; leaving both
    // spellings behind is another duplicate-field parse error. Collapse to
    // the canonical camelCase json name.
    delete result.grouped_models;
    delete result.groupedModels;
    result.groupedModels = { ...upstreamGrouped, ...customGroupedModels };
  }

  if (!entries.length) return result;

  const ids = [...new Set(topLevelIds)];
  // Same proto field under two spellings (agentModelSorts/agent_model_sorts):
  // keep whichever array spelling is already present, never both. Read before
  // deleting: the key must survive under exactly one spelling.
  const sorts = Array.isArray(result.agentModelSorts)
    ? result.agentModelSorts
    : Array.isArray(result.agent_model_sorts)
      ? result.agent_model_sorts
      : [];
  const sortsKey: string = Array.isArray(result.agentModelSorts)
    ? 'agentModelSorts'
    : Array.isArray(result.agent_model_sorts)
      ? 'agent_model_sorts'
      : 'agentModelSorts';
  delete result.agentModelSorts;
  delete result.agent_model_sorts;
  let attached = false;
  result[sortsKey] = sorts.map((sort) => {
    if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups)) return sort;
    return {
      ...sort,
      groups: sort.groups.map((group: unknown) => {
        if (!group || typeof group !== 'object') return group;
        const original = group as Record<string, unknown>;
        if (!Array.isArray(original.modelIds)) return group;
        attached = true;
        return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
      }),
    };
  });
  if (!attached) (result[sortsKey] as unknown[]).push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
  return result;
}
