<script setup>
import { computed } from 'vue';
import { usePanelChromeStore } from '../stores/panelChrome.js';
import { vPanelState } from './panelState.js';
import { t } from '../../i18n/index.js';

defineOptions({ inheritAttrs: false });
const props = defineProps({ id: { type: String, required: true }, title: { type: String, required: true }, startCollapsed: Boolean });
const chrome = usePanelChromeStore();
const collapsed = computed(() => chrome.panels[props.id]?.collapsed ?? props.startCollapsed);
</script>

<template>
  <section v-panel-state="id" v-bind="$attrs" :id="id" :data-panel-id="id" :class="{ collapsed: startCollapsed }" class="arena-drawer-panel panel-collapsible">
    <div :class="`${id}-inner`" class="arena-drawer-panel__inner ui-scroll" data-rail-scroller>
      <header class="arena-drawer-panel__header panel-header">
        <div class="arena-drawer-panel__title"><slot name="title">{{ title }}</slot></div>
        <slot name="actions" />
        <button class="arena-drawer-panel__close panel-collapse-btn" type="button" :data-collapse-target="id" :aria-label="collapsed ? t('Expand {name}', { name: title }) : t('Close')" @click="chrome.act('toggle', id)">×</button>
      </header>
      <slot />
    </div>
  </section>
</template>
