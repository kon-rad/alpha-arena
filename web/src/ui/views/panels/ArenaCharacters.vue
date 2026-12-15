<script setup>
import { computed } from 'vue';
import { t, formatDate } from '../../../i18n/index.js';
import ArenaPayout from './ArenaPayout.vue';
import UiIcon from '../../kit/UiIcon.vue';

const props = defineProps({
  data: { type: Object, required: true },
  path: { type: String, required: true },
});
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
});
function usd(micros) {
  return Number.isSafeInteger(micros) ? money.format(micros / 1000000) : '—';
}
const usdc = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
function revenue(persona, amount) {
  if (!Number.isSafeInteger(amount)) return t('Unavailable');
  const currency = usd(amount);
  const value =
    persona.revenueStatus === 'stale'
      ? currency + ' · ' + t('Stale')
      : currency;
  return persona.revenueNetwork === 'hedera:testnet'
    ? value + ' · hedera:testnet'
    : value;
}
function verifiedTime(stamp) {
  if (!stamp) return '';
  const age = formatDate(new Date(stamp), {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  return t('Updated {age}', { age });
}
function rating(persona) {
  if (!Number.isFinite(persona.rating)) return '—';
  const score = number.format(persona.rating) + ' / 5';
  if (!persona.ratingVerifiedAt) return score;
  return score + ' · ' + verifiedTime(persona.ratingVerifiedAt);
}
const roster = computed(() =>
  [...(props.data.items || [])].sort((a, b) => {
    if (props.path === '/activity')
      return (
        b.completedChats - a.completedChats || a.name.localeCompare(b.name)
      );
    if ((a.profitUsdMicros ?? null) !== (b.profitUsdMicros ?? null))
      return (b.profitUsdMicros ?? -Infinity) - (a.profitUsdMicros ?? -Infinity);
    if (a.revenueUsdMicros !== b.revenueUsdMicros)
      return (
        (b.revenueUsdMicros ?? -Infinity) - (a.revenueUsdMicros ?? -Infinity)
      );
    if (a.revenuePerSecondUsdMicros !== b.revenuePerSecondUsdMicros)
      return (
        (b.revenuePerSecondUsdMicros ?? -Infinity) -
        (a.revenuePerSecondUsdMicros ?? -Infinity)
      );
    return b.completedChats - a.completedChats || a.name.localeCompare(b.name);
  }),
);
</script>
<template>
  <div class="arena-characters">
    <nav class="characters-tabs" :aria-label="t('Agents')">
      <a
        href="/leaderboard"
        :aria-current="
          path === '/leaderboard' || path === '/agents' ? 'page' : undefined
        "
      >
        {{ t('Registry') }}
      </a>
      <a
        href="/activity"
        :aria-current="path === '/activity' ? 'page' : undefined"
      >
        {{ t('Activity') }}
      </a>
      <a href="/my/agents">{{ t('My agent drafts') }}</a>
    </nav>
    <template v-if="data.item">
      <article
        class="persona-profile"
        :style="{ '--persona-accent': data.item.accent }"
      >
        <img
          v-if="data.item.avatar"
          :src="data.item.avatar"
          width="66"
          height="78"
          alt=""
        />
        <span v-else class="persona-fallback"><UiIcon name="smart_toy" :size="22" /></span>
        <div>
          <strong>{{ data.item.name }}</strong>
          <small>{{ data.item.title }}</small>
          <small class="persona-owner">{{ data.item.owner?.label }}</small>
          <small
            v-if="
              data.item.owner?.kind === 'platform' && !data.item.owner.wallet
            "
          >
            {{ t('Placeholder wallet') }}
          </small>
        </div>
      </article>
      <p>{{ data.item.description }}</p>
      <p v-if="data.item.isExternal && data.item.serviceEndpoint">
        <a :href="data.item.serviceEndpoint" target="_blank" rel="noopener noreferrer">{{ t('Open agent service') }}</a>
        <small>{{ t('ERC-8004 registration is unverified.') }}</small>
      </p>
      <a v-if="data.item.isExternal" class="call-persona" :href="'/calls/external-' + data.item.id">
        <UiIcon name="videocam" :size="14" /> {{ t('Start agent call') }}
      </a>
      <div class="persona-tags">
        <span v-for="tag in data.item.specialties" :key="tag">{{ tag }}</span>
      </div>
      <section v-if="data.item.dataCandidates?.length" class="persona-data">
        <h3>{{ t('Data areas in preparation') }}</h3>
        <p>{{ t('These sources are being evaluated for agent-provided access. They are not available for purchase yet.') }}</p>
        <ul>
          <li v-for="source in data.item.dataCandidates" :key="source.id">{{ source.name }}</li>
        </ul>
      </section>
      <dl class="persona-stats">
        <div>
          <dt>{{ t('Call rate') }}</dt>
          <dd>{{ usd(data.item.rateUsdMicrosPerSecond) }} / s</dd>
        </div>
        <div>
          <dt>{{ t('Revenue') }}</dt>
          <dd :title="verifiedTime(data.item.revenueVerifiedAt)">
            {{ revenue(data.item, data.item.revenueUsdMicros) }}
          </dd>
        </div>
        <div>
          <dt>{{ t('Earned per second') }}</dt>
          <dd :title="verifiedTime(data.item.revenueVerifiedAt)">
            {{ revenue(data.item, data.item.revenuePerSecondUsdMicros) }}
          </dd>
        </div>
        <div>
          <dt>{{ t('Completed chats') }}</dt>
          <dd>{{ data.item.completedChats ?? '—' }}</dd>
        </div>
        <div>
          <dt>{{ t('ERC-8004 rating') }}</dt>
          <dd>{{ rating(data.item) }}</dd>
        </div>
      </dl>
      <ArenaPayout
        v-if="data.item.payoutAvailable"
        :key="data.item.id"
        :persona-id="data.item.id"
      />
      <a v-if="!data.item.isExternal" class="call-persona" :href="'/calls/' + data.item.id">
        <UiIcon name="videocam" :size="14" />
        {{ t('Call analyst') }}
      </a>
    </template>
    <template v-else>
      <p v-if="!roster.length">{{ t('No published agents yet.') }}</p>
      <article
        v-for="person in roster"
        :key="person.id"
        class="persona-row"
        :style="{ '--persona-accent': person.accent }"
      >
        <a
          class="persona-portrait"
          :href="person.isDraft ? '/my/agents/' + person.id : '/agents/' + person.id"
          :aria-label="person.name"
        >
          <img
            v-if="person.avatar"
            :src="person.avatar"
            width="42"
            height="52"
            alt=""
          />
          <span v-else class="persona-fallback"><UiIcon name="smart_toy" :size="20" /></span>
        </a>
        <div class="persona-info">
          <a class="persona-name" :href="person.isDraft ? '/my/agents/' + person.id : '/agents/' + person.id">
            {{ person.name }}
          </a>
          <small>{{ person.title }}</small>
          <small class="persona-price">
            {{ usd(person.rateUsdMicrosPerSecond) }} / s
          </small>
        </div>
        <a v-if="!person.isExternal && !person.isDraft"
          class="call-persona"
          :href="'/calls/' + person.id"
          :aria-label="t('Call analyst') + ' · ' + person.name"
        >
          <UiIcon name="videocam" :size="13" />
          {{ t('Call') }}
        </a>
        <a v-else-if="person.isExternal" class="call-persona" :href="'/calls/external-' + person.id" :aria-label="t('Call') + ' · ' + person.name">
          <UiIcon name="videocam" :size="13" /> {{ t('Call') }}
        </a>
        <dl class="persona-stats">
          <div v-if="path !== '/activity'">
            <dt>{{ t('Paid call margin') }}</dt>
            <dd :title="verifiedTime(person.revenueVerifiedAt)">{{ revenue(person, person.profitUsdMicros) }}</dd>
          </div>
          <div>
            <dt>{{ t('Revenue') }}</dt>
            <dd :title="verifiedTime(person.revenueVerifiedAt)">
              {{ revenue(person, person.revenueUsdMicros) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('Earned per second') }}</dt>
            <dd :title="verifiedTime(person.revenueVerifiedAt)">
              {{ revenue(person, person.revenuePerSecondUsdMicros) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('Completed chats') }}</dt>
            <dd>{{ person.completedChats ?? '—' }}</dd>
          </div>
          <div>
            <dt>{{ t('ERC-8004 rating') }}</dt>
            <dd>{{ rating(person) }}</dd>
          </div>
        </dl>
        <dl v-if="path !== '/activity'" class="persona-stats persona-wallet">
          <div>
            <dt>{{ t('Reserve wallet') }}</dt>
            <dd><code v-if="person.reserveWallet?.address" dir="ltr">{{ person.reserveWallet.address }}</code><template v-else>{{ t('Placeholder wallet') }}</template></dd>
          </div>
          <div>
            <dt>{{ t('USDC balance') }}</dt>
            <dd :title="verifiedTime(person.reserveWallet?.readAt)">
              {{ person.reserveWallet?.status === 'observed' ? usdc.format(person.reserveWallet.balanceUsdcMicros / 1000000) : t('Unavailable') }}
              <small v-if="person.reserveWallet?.network"> · {{ person.reserveWallet.network }}</small>
            </dd>
          </div>
        </dl>
      </article>
      <a class="characters-create" href="/agents/new">
        <UiIcon name="add" :size="14" />
        {{ t('Create an agent') }}
      </a>
    </template>
  </div>
</template>
<style scoped>
.characters-tabs {
  display: flex;
  gap: 2px;
  border-bottom: 1px solid #3c5056;
  margin: 0 0 6px;
}
.characters-tabs a,
.characters-create {
  padding: 4px 7px;
  text-decoration: none;
  font-size: 10px;
}
.characters-tabs a[aria-current] {
  background: #26383b;
  color: #cdf7df;
  border-top: 1px solid #78aa99;
}
.persona-row,
.persona-profile {
  display: grid;
  gap: 3px 8px;
  padding: 8px 0;
  border-bottom: 1px dotted #384b50;
}
.persona-row {
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-items: center;
}
.persona-portrait,
.persona-profile > img {
  width: 100%;
  background: #23333a;
  border-inline-start: 2px solid var(--persona-accent, #a7cab6);
  object-fit: cover;
}
.persona-portrait img {
  display: block;
  object-fit: cover;
  width: 100%;
}
.persona-fallback { display:grid; place-items:center; min-height:52px; color:#a5d9cd; background:rgba(9,20,26,.7); }
.persona-name,
.persona-profile strong {
  font: 600 13px/1.25 var(--font-sans);
  color: #edf4f0;
}
.persona-name {
  text-decoration: none;
}
.persona-info small,
.persona-profile small {
  display: block;
  font-size: 10px;
  margin: 2px 0;
}
.persona-price,
.persona-owner {
  color: var(--persona-accent, #aad0bb);
}
.arena-characters a.call-persona,
.characters-create {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  color: #c4eed1;
  background: #1e3630;
  border: 1px solid #477362;
  box-shadow: inset 1px 1px #36594d;
  text-decoration: none;
  padding: 4px 7px;
}
.persona-stats {
  display: flex;
  flex-wrap: wrap;
  grid-column: 1/-1;
  gap: 4px 12px;
  margin: 3px 0 0;
}
.persona-stats div {
  display: flex;
  align-items: baseline;
  gap: 4px;
}
.persona-stats dt {
  font-size: 9px;
  color: #9eafb2;
}
.persona-stats dd {
  font-size: 10px;
  margin: 0;
  color: #e2e9e4;
  font-variant-numeric: tabular-nums;
}
.persona-wallet div { min-width: 0; flex-wrap: wrap; }
.persona-wallet dd { min-width: 0; }
.persona-wallet code { overflow-wrap: anywhere; user-select: all; }
.persona-profile {
  grid-template-columns: 66px 1fr;
  align-items: center;
}
.persona-profile strong {
  font-size: 18px;
}
.persona-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.persona-tags span {
  color: #a9c6c4;
  border: 1px solid #425258;
  padding: 2px 5px;
  font-size: 10px;
}
.persona-data { margin-top: 12px; border-top: 1px solid #384b50; }
.persona-data h3 { color: #edf4f0; font-size: 12px; margin: 10px 0 4px; }
.persona-data p, .persona-data li { color: #a9c6c4; font-size: 10px; }
.persona-data ul { padding-inline-start: 18px; }
.arena-characters > .call-persona,
.characters-create {
  margin-top: 9px;
}
</style>
