// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, it, vi } from 'vitest';
import { defineClientDemo } from '../docs/.vitepress/theme/client-demo';

it('loads the demo only on the client and forwards the Markdown code slot', async () => {
  const load = vi.fn(async () =>
    defineComponent({
      setup(_, { slots }) {
        return () => h('section', slots.code?.());
      },
    }),
  );
  const Demo = defineClientDemo(load);
  const slots = { code: () => h('pre', 'query.start()') };

  await renderToString(h(Demo, null, slots));
  expect(load).not.toHaveBeenCalled();

  const wrapper = mount(Demo, { slots });
  try {
    await flushPromises();
    expect(load).toHaveBeenCalledOnce();
    expect(wrapper.get('pre').text()).toBe('query.start()');
  } finally {
    wrapper.unmount();
  }
});
