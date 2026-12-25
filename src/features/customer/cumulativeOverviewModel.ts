import type { FactField, KnowledgeSnapshot, Source } from '@contracts/customerKnowledge';

export type CumulativeOverviewRead =
  | { status: 'not-connected' | 'loading' | 'error' }
  | { status: 'ready'; snapshot: KnowledgeSnapshot };

export interface CumulativeOverviewItem {
  readonly key: string;
  readonly fieldKey: FactField;
  readonly itemId: string;
  readonly revision: number;
  readonly value: string;
  readonly sourceRefs: readonly Readonly<Source>[];
}

interface SupportedSection {
  readonly status: 'ready' | 'empty';
  readonly items: readonly CumulativeOverviewItem[];
}

const sectionFields = {
  summary: 'overview',
  profile: 'profile',
  needs: 'need',
  contacts: 'contact',
  businessPains: 'pain',
  scenes: 'poc',
  talkTracks: 'talk',
} as const satisfies Record<string, FactField>;

const unsupported = { status: 'unsupported' } as const;

export type CumulativeOverviewModel =
  | { readonly status: 'not-connected' | 'loading' | 'error'; readonly customerGroupId: number }
  | {
    readonly status: 'ready' | 'empty';
    readonly customerGroupId: number;
    readonly snapshotVersion: string;
    readonly deletedSlots: readonly Readonly<NonNullable<KnowledgeSnapshot['deletedSlots']>[number]>[];
    readonly sections: Readonly<Record<keyof typeof sectionFields, SupportedSection> & {
      workflow: typeof unsupported;
      statements: typeof unsupported;
      procurement: typeof unsupported;
      nextActions: typeof unsupported;
    }>;
  };

// Input must be the full authorized display snapshot, including #409's server
// privacy projection. This adapter neither authorizes access nor parses text.
// Do not merge previous snapshots here: absent items may be deleted or revoked.
export function cumulativeOverviewModel(customerGroupId: number, read: CumulativeOverviewRead): CumulativeOverviewModel {
  if (read.status !== 'ready') return { status: read.status, customerGroupId };
  const { snapshot } = read;
  if (snapshot.customerGroupId !== customerGroupId) return { status: 'error', customerGroupId };

  function section(fieldKey: FactField): SupportedSection {
    const items = snapshot.items.filter(item => item.fieldKey === fieldKey).map(item => ({
      key: JSON.stringify([customerGroupId, item.fieldKey, item.itemId]),
      fieldKey: item.fieldKey,
      itemId: item.itemId,
      revision: item.revision,
      value: item.value,
      sourceRefs: item.sourceRefs.map(source => ({ ...source })),
    }));
    return { status: items.length ? 'ready' : 'empty', items };
  }

  return {
    status: snapshot.items.length ? 'ready' : 'empty',
    customerGroupId,
    snapshotVersion: snapshot.snapshotVersion,
    deletedSlots: (snapshot.deletedSlots ?? []).map(slot => ({ ...slot })),
    sections: {
      summary: section(sectionFields.summary),
      profile: section(sectionFields.profile),
      needs: section(sectionFields.needs),
      contacts: section(sectionFields.contacts),
      businessPains: section(sectionFields.businessPains),
      scenes: section(sectionFields.scenes),
      talkTracks: section(sectionFields.talkTracks),
      workflow: unsupported,
      statements: unsupported,
      procurement: unsupported,
      nextActions: unsupported,
    },
  };
}
