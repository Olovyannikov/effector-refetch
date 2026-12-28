// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { fork, scopeBind } from 'effector';
import { act, render } from '@testing-library/react';
import { Provider as ReactProvider } from 'effector-react';
import { createComponent, createEffect, createRoot, createSignal } from 'solid-js';
import { Provider as SolidProvider } from 'effector-solid';
import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { EffectorScopePlugin } from 'effector-vue';
import { users } from '../examples/users';
import { useUserName as useReactName } from '../examples/react-user-name';
import { useUserName as useSolidName } from '../examples/solid-user-name';
import { useUserName as useVueName } from '../examples/vue-user-name';

const ada = { id: 1, name: 'Ada' };
const grace = { id: 2, name: 'Grace' };
const updates = [[ada], [ada, grace], [grace]];

it('React skips unrelated rows, clears removed names and reselects when the key changes', () => {
  const scope = fork();
  const write = scopeBind(users.setData, { scope });
  const seen: unknown[] = [];
  function Name({ id }: { id: number }) {
    const name = useReactName(id);
    seen.push(name);
    return <span>{name}</span>;
  }
  const view = (id: number) => (
    <ReactProvider value={scope}>
      <Name id={id} />
    </ReactProvider>
  );
  const wrapper = render(view(1));
  try {
    for (const rows of updates)
      act(() => {
        write(rows);
      });
    expect(wrapper.container.textContent).toBe('');
    wrapper.rerender(view(2));
    expect(seen).toEqual([null, 'Ada', null, 'Grace']);
  } finally {
    wrapper.unmount();
  }
});

it('Solid only publishes changes to the selected name in its fork', () => {
  const scope = fork();
  const write = scopeBind(users.setData, { scope });
  const seen: unknown[] = [];
  const [id, setId] = createSignal(1);
  const stop = createRoot((dispose) => {
    createComponent(SolidProvider, {
      value: scope,
      get children() {
        const name = useSolidName(id);
        createEffect(() => {
          seen.push(name());
        });
        return null;
      },
    });
    return dispose;
  });
  try {
    for (const rows of updates) write(rows);
    setId(2);
    expect(seen).toEqual([null, 'Ada', null, 'Grace']);
  } finally {
    stop();
  }
});

it('Vue only renders changes to the selected name in its fork', async () => {
  const scope = fork();
  const write = scopeBind(users.setData, { scope });
  const seen: unknown[] = [];
  const id = ref(1);
  const wrapper = mount(
    defineComponent({
      setup() {
        const name = useVueName(() => id.value);
        return () => {
          seen.push(name.value);
          return h('span', name.value ?? '');
        };
      },
    }),
    { global: { plugins: [EffectorScopePlugin({ scope }) as never] } },
  );
  try {
    for (const rows of updates) {
      write(rows);
      await nextTick();
    }
    id.value = 2;
    await nextTick();
    expect(seen).toEqual([null, 'Ada', null, 'Grace']);
  } finally {
    wrapper.unmount();
  }
});
