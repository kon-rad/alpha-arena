<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { t } from '../../../i18n/index.js';
import {
  getWalletOptions,
  requestWalletDiscovery,
  subscribeWalletOptions,
} from '../../../arena/walletProviders.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  connectingWallet: { type: Object, default: null },
  connectError: { type: String, default: '' },
});

const emit = defineEmits(['close', 'select']);

const wallets = ref(getWalletOptions());
const selectedUnavailable = ref(null);
let unsubscribe = null;

function refreshWallets() {
  requestWalletDiscovery();
  wallets.value = getWalletOptions();
}

function handleKeydown(event) {
  if (props.open && event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  }
}

function choose(wallet) {
  if (!wallet.installed || !wallet.provider) {
    selectedUnavailable.value = wallet;
    return;
  }
  selectedUnavailable.value = null;
  emit('select', wallet);
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      selectedUnavailable.value = null;
      refreshWallets();
    }
  },
  { immediate: true },
);

onMounted(() => {
  unsubscribe = subscribeWalletOptions((next) => {
    wallets.value = next;
  });
  window.addEventListener('keydown', handleKeydown);
});

onBeforeUnmount(() => {
  unsubscribe?.();
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="arena-wallet-backdrop"
      role="presentation"
      @click.self="emit('close')"
    >
      <div
        class="arena-wallet-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="arena-wallet-modal-title"
      >
        <header class="arena-wallet-modal__header">
          <div class="arena-wallet-modal__title-group">
            <span class="arena-wallet-modal__dot" aria-hidden="true" />
            <h2 id="arena-wallet-modal-title">{{ t('Connect a Wallet') }}</h2>
          </div>
          <button
            type="button"
            class="arena-wallet-modal__close"
            :aria-label="t('Close')"
            @click="emit('close')"
          >
            ✕
          </button>
        </header>

        <div class="arena-wallet-modal__body">
          <aside class="arena-wallet-modal__list" :aria-label="t('Available wallets')">
            <div v-if="wallets.installed.length" class="arena-wallet-modal__group">
              <div class="arena-wallet-modal__group-label">{{ t('Installed') }}</div>
              <button
                v-for="w in wallets.installed"
                :key="'inst-' + w.id"
                type="button"
                class="arena-wallet-row"
                :class="{
                  'is-active': connectingWallet?.id === w.id,
                }"
                :disabled="Boolean(connectingWallet)"
                @click="choose(w)"
              >
                <span
                  class="arena-wallet-row__icon"
                  :style="{ '--wallet-accent': w.accent }"
                >
                  <img v-if="w.icon" :src="w.icon" :alt="''" width="24" height="24" />
                  <span v-else class="arena-wallet-row__badge">{{ w.badge }}</span>
                </span>
                <span class="arena-wallet-row__name">{{ w.name }}</span>
                <span class="arena-wallet-row__pill is-installed">{{ t('Installed') }}</span>
              </button>
            </div>

            <div v-if="wallets.popular.length" class="arena-wallet-modal__group">
              <div class="arena-wallet-modal__group-label">{{ t('Popular') }}</div>
              <button
                v-for="w in wallets.popular"
                :key="'pop-' + w.id"
                type="button"
                class="arena-wallet-row"
                :class="{
                  'is-active': selectedUnavailable?.id === w.id,
                }"
                :disabled="Boolean(connectingWallet)"
                @click="choose(w)"
              >
                <span
                  class="arena-wallet-row__icon"
                  :style="{ '--wallet-accent': w.accent }"
                >
                  <span class="arena-wallet-row__badge">{{ w.badge }}</span>
                </span>
                <span class="arena-wallet-row__name">{{ w.name }}</span>
                <span class="arena-wallet-row__pill">{{ t('Get') }}</span>
              </button>
            </div>
          </aside>

          <section class="arena-wallet-modal__detail">
            <template v-if="connectingWallet">
              <div class="arena-wallet-status">
                <div
                  class="arena-wallet-status__icon"
                  :class="{ 'is-pulsing': !connectError }"
                  :style="{ '--wallet-accent': connectingWallet.accent }"
                >
                  <img
                    v-if="connectingWallet.icon"
                    :src="connectingWallet.icon"
                    :alt="''"
                    width="44"
                    height="44"
                  />
                  <span v-else>{{ connectingWallet.badge }}</span>
                </div>
                <h3>
                  {{
                    connectError
                      ? t('Connection declined')
                      : t('Opening') + ' ' + connectingWallet.name + '…'
                  }}
                </h3>
                <p v-if="!connectError">
                  {{ t('Confirm connection in the extension window to continue.') }}
                </p>
                <p v-else class="arena-wallet-status__error" role="alert">
                  {{ connectError }}
                </p>
                <button
                  v-if="connectError"
                  type="button"
                  class="arena-wallet-cta"
                  @click="choose(connectingWallet)"
                >
                  {{ t('Retry') }}
                </button>
              </div>
            </template>

            <template v-else-if="selectedUnavailable">
              <div class="arena-wallet-status">
                <div
                  class="arena-wallet-status__icon"
                  :style="{ '--wallet-accent': selectedUnavailable.accent }"
                >
                  <span>{{ selectedUnavailable.badge }}</span>
                </div>
                <h3>{{ selectedUnavailable.name }} {{ t('is not detected') }}</h3>
                <p>
                  {{
                    t(
                      'Install the browser extension, then refresh this page to connect with it directly.',
                    )
                  }}
                </p>
                <a
                  v-if="selectedUnavailable.downloadUrl"
                  class="arena-wallet-cta"
                  :href="selectedUnavailable.downloadUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{ t('Get') }} {{ selectedUnavailable.name }} ↗
                </a>
              </div>
            </template>

            <template v-else>
              <div class="arena-wallet-onboarding">
                <h3>{{ t('What is a Wallet?') }}</h3>
                <div class="arena-wallet-onboarding__item">
                  <strong>{{ t('Your AlphaArena Identity') }}</strong>
                  <p>
                    {{
                      t(
                        'Sign in with Ethereum, Polygon, Hedera, or Ronin to save your profile, drafts, and analyst preferences.',
                      )
                    }}
                  </p>
                </div>
                <div class="arena-wallet-onboarding__item">
                  <strong>{{ t('Choose Your Extension') }}</strong>
                  <p>
                    {{
                      t(
                        'Multiple browser wallets installed? Select MetaMask, Ronin Wallet, Rainbow, or any detected wallet on the left.',
                      )
                    }}
                  </p>
                </div>
              </div>
            </template>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.arena-wallet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(4, 8, 12, 0.72);
  backdrop-filter: blur(6px);
}

.arena-wallet-modal {
  width: min(640px, 100%);
  max-height: min(460px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid rgba(157, 193, 201, 0.25);
  background: rgba(10, 15, 20, 0.94);
  color: #dce6e6;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  overflow: hidden;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
}

.arena-wallet-modal__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: rgba(24, 36, 44, 0.78);
  border-bottom: 1px solid rgba(157, 193, 201, 0.18);
}

.arena-wallet-modal__title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arena-wallet-modal__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #31d3df;
  box-shadow: 0 0 8px rgba(49, 211, 223, 0.65);
}

.arena-wallet-modal__header h2 {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #e8f3f2;
}

.arena-wallet-modal__close {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(157, 193, 201, 0.22);
  border-radius: 8px;
  background: rgba(15, 23, 30, 0.8);
  color: #a7bbc1;
  font-size: 12px;
  cursor: pointer;
}

.arena-wallet-modal__close:hover,
.arena-wallet-modal__close:focus-visible {
  color: #fff;
  border-color: rgba(166, 234, 213, 0.45);
  background: rgba(49, 211, 223, 0.16);
  outline: none;
}

.arena-wallet-modal__body {
  display: grid;
  grid-template-columns: 256px 1fr;
  min-height: 320px;
  overflow: hidden;
}

.arena-wallet-modal__list {
  padding: 12px;
  border-right: 1px solid rgba(157, 193, 201, 0.15);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.arena-wallet-modal__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.arena-wallet-modal__group-label {
  padding: 0 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #88a4ab;
}

.arena-wallet-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: rgba(20, 30, 38, 0.55);
  color: #e4efef;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.arena-wallet-row:hover:not(:disabled),
.arena-wallet-row:focus-visible,
.arena-wallet-row.is-active {
  background: rgba(49, 211, 223, 0.14);
  border-color: rgba(166, 234, 213, 0.35);
  outline: none;
}

.arena-wallet-row:disabled {
  opacity: 0.6;
  cursor: wait;
}

.arena-wallet-row__icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--wallet-accent, #31d3df) 22%, rgba(12, 18, 24, 0.9));
  border: 1px solid color-mix(in srgb, var(--wallet-accent, #31d3df) 45%, transparent);
  overflow: hidden;
}

.arena-wallet-row__icon img {
  width: 20px;
  height: 20px;
  object-fit: contain;
}

.arena-wallet-row__badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 700;
  color: #eef7f7;
}

.arena-wallet-row__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.arena-wallet-row__pill {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(157, 193, 201, 0.12);
  color: #9bb4bc;
}

.arena-wallet-row__pill.is-installed {
  background: rgba(49, 211, 223, 0.16);
  color: #a6ead5;
}

.arena-wallet-modal__detail {
  padding: 24px 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow-y: auto;
}

.arena-wallet-onboarding {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.arena-wallet-onboarding h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #eef7f7;
}

.arena-wallet-onboarding__item strong {
  display: block;
  margin-bottom: 4px;
  font-size: 13px;
  color: #a6ead5;
}

.arena-wallet-onboarding__item p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: #a7bbc1;
}

.arena-wallet-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}

.arena-wallet-status__icon {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 16px;
  font-weight: 700;
  background: color-mix(in srgb, var(--wallet-accent, #31d3df) 24%, rgba(12, 18, 24, 0.9));
  border: 1px solid color-mix(in srgb, var(--wallet-accent, #31d3df) 55%, transparent);
  color: #fff;
}

.arena-wallet-status__icon.is-pulsing {
  box-shadow: 0 0 0 0 rgba(49, 211, 223, 0.45);
  animation: arena-wallet-pulse 1.5s infinite;
}

.arena-wallet-status h3 {
  margin: 4px 0 0;
  font-size: 15px;
  color: #eef7f7;
}

.arena-wallet-status p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: #a7bbc1;
  max-width: 280px;
}

.arena-wallet-status__error {
  color: #fbbf24;
}

.arena-wallet-cta {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 16px;
  border-radius: 8px;
  border: 1px solid rgba(166, 234, 213, 0.4);
  background: rgba(49, 211, 223, 0.18);
  color: #a6ead5;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.arena-wallet-cta:hover,
.arena-wallet-cta:focus-visible {
  background: rgba(49, 211, 223, 0.28);
  color: #fff;
  outline: none;
}

@keyframes arena-wallet-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(49, 211, 223, 0.45);
  }
  70% {
    box-shadow: 0 0 0 12px rgba(49, 211, 223, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(49, 211, 223, 0);
  }
}

@media (max-width: 600px) {
  .arena-wallet-modal__body {
    grid-template-columns: 1fr;
  }
  .arena-wallet-modal__list {
    border-right: none;
    border-bottom: 1px solid rgba(157, 193, 201, 0.15);
    max-height: 220px;
  }
}
</style>
