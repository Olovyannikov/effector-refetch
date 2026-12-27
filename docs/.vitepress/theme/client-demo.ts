import { defineAsyncComponent, defineComponent, h, onMounted, ref, type AsyncComponentLoader } from 'vue';

// VitePress's defineClientComponent mounts the demo without its Markdown slots.
export function defineClientDemo(load: AsyncComponentLoader) {
  const Demo = defineAsyncComponent(load);
  return defineComponent({
    setup(_, { slots }) {
      const mounted = ref(false);
      onMounted(() => {
        mounted.value = true;
      });
      return () => (mounted.value ? h(Demo, null, slots) : null);
    },
  });
}
