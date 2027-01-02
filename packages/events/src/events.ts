import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database, Json } from '@odb/supabase';

type Client = SupabaseClient<Database>;

type Functions = Database['public']['Functions'];

export type ActorKind = Database['public']['Enums']['event_actor_kind'];

export type AggregateType =
  | 'deal'
  | 'deal_box'
  | 'checklist_item'
  | 'approval'
  | 'deal_participant'
  | 'dr_document'
  | 'meeting'
  | 'meeting_action_item'
  | 'contract'
  | 'offer'
  | 'deal_milestone'
  | 'deal_update';

export type EventType =
  | 'deal.created'
  | 'deal.updated'
  | 'deal.stage_changed'
  | 'deal.duplicate_flagged'
  | 'deal.duplicate_cleared'
  | 'deal.resolved'
  | 'deal.archived'
  | 'deal.unarchived'
  | 'deal.listing_status_changed'
  | 'deal.financials_adopted'
  | 'deal.earnings_basis_changed'
  | 'deal.brought_by_set'
  | 'deal.close_deadline_set'
  | 'deal_box.set'
  | 'checklist_item.added'
  | 'checklist_item.removed'
  | 'checklist_item.status_changed'
  | 'checklist_item.rescheduled'
  | 'checklist_item.details_set'
  | 'checklist_item.waiting_on_set'
  | 'checklist_item.note_posted'
  | 'checklist_item.document_linked'
  | 'approval.requested'
  | 'approval.decided'
  | 'deal_participant.added'
  | 'dr_document.added'
  | 'dr_document.moved'
  | 'dr_document.removed'
  | 'meeting.scheduled'
  | 'meeting.updated'
  | 'meeting_action_item.added'
  | 'meeting_action_item.removed'
  | 'meeting_action_item.updated'
  | 'contract.created'
  | 'contract.version_set'
  | 'contract.version_added'
  | 'contract.version_shown_to_seller_side'
  | 'contract.comment_posted'
  | 'contract.signature_requested'
  | 'contract.signature_status_changed'
  | 'contract.signature_envelope_missing'
  | 'contract.extension_noted'
  | 'contract.extension_rescheduled'
  | 'offer.drafted'
  | 'offer.version_added'
  | 'offer.submitted'
  | 'offer.countered'
  | 'offer.accepted'
  | 'offer.rejected'
  | 'offer.withdrawn'
  | 'offer.expired'
  | 'deal_milestone.set'
  | 'deal_milestone.removed'
  | 'deal_update.sent';

type MilestoneKind = Database['public']['Enums']['milestone_kind'];

// The projector writes both dates from every set, so an omitted date would
// clear it; sharing alone keeps its value when left out.
export type DealMilestoneSetPayload = {
  target_on: string | null;
  actual_on: string | null;
  shared?: boolean;
  extension_id?: string;
  exclusivity_end_before?: string | null;
} & (
  | { kind: Exclude<MilestoneKind, 'custom'>; label?: never }
  | { kind: 'custom'; label: string }
);

export type DealMilestoneRemovedPayload = Record<string, never>;

export type LoiExtensionCreatedPayload = {
  type: 'loi_extension';
  parent_contract_id: string;
  extends_to: string;
};

export type ContractExtensionNotedPayload = {
  note: string;
  noted_on: string;
};

export type ContractExtensionRescheduledPayload = {
  extends_to: string;
};

export type AppendDealEventResult = Functions['append_deal_event']['Returns'];

export interface DealEventInput {
  aggregateType: AggregateType;
  aggregateId: string;
  eventType: EventType;
  payload: Json;
  expectedAggregateSeq?: number;
  actorKind?: ActorKind;
  actorVia?: string;
}

export type AppendDealEventInput = DealEventInput & { dealId: string };

export async function appendDealEvent(
  client: Client,
  input: AppendDealEventInput,
): Promise<AppendDealEventResult> {
  const { data, error } = await client.rpc('append_deal_event', {
    p_deal_id: input.dealId,
    p_aggregate_type: input.aggregateType,
    p_aggregate_id: input.aggregateId,
    p_event_type: input.eventType,
    p_payload: input.payload,
    ...(input.expectedAggregateSeq !== undefined && {
      p_expected_aggregate_seq: input.expectedAggregateSeq,
    }),
    ...(input.actorKind !== undefined && {
      p_actor_kind: input.actorKind,
    }),
    ...(input.actorVia !== undefined && {
      p_actor_via: input.actorVia,
    }),
  });

  if (error) {
    throw error;
  }

  return data;
}

export async function appendDealEvents(
  client: Client,
  dealId: string,
  events: DealEventInput[],
): Promise<AppendDealEventResult> {
  const { data, error } = await client.rpc('append_deal_events', {
    p_deal_id: dealId,
    p_events: events.map((event) => ({
      aggregate_type: event.aggregateType,
      aggregate_id: event.aggregateId,
      event_type: event.eventType,
      payload: event.payload,
      ...(event.expectedAggregateSeq !== undefined && {
        expected_aggregate_seq: event.expectedAggregateSeq,
      }),
      ...(event.actorKind !== undefined && {
        actor_kind: event.actorKind,
      }),
      ...(event.actorVia !== undefined && {
        actor_via: event.actorVia,
      }),
    })),
  });

  if (error) {
    throw error;
  }

  return data;
}
