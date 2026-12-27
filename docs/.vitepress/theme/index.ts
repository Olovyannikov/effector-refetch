import DefaultTheme from 'vitepress/theme';
import { defineClientComponent } from 'vitepress';
import TwoslashFloatingVue from '@shikijs/vitepress-twoslash/client';
import '@shikijs/vitepress-twoslash/style.css';
import { defineClientDemo } from './client-demo';
import './custom.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }: { app: import('vue').App }) {
    app.use(TwoslashFloatingVue);
    // client-only: the live demos run effector + effector-vue in the browser
    app.component(
      'DevtoolsDemo',
      defineClientComponent(() => import('./components/DevtoolsDemo.vue')),
    );
    app.component(
      'DevtoolsWidget',
      defineClientComponent(() => import('./components/DevtoolsWidget.vue')),
    );
    app.component(
      'LanesDemo',
      defineClientDemo(() => import('./components/LanesDemo.vue')),
    );
    app.component(
      'InfinitePokedexDemo',
      defineClientDemo(() => import('./components/InfinitePokedexDemo.vue')),
    );
    app.component(
      'OptimisticTodosDemo',
      defineClientDemo(() => import('./components/OptimisticTodosDemo.vue')),
    );
    app.component(
      'AuthBarrierDemo',
      defineClientDemo(() => import('./components/AuthBarrierDemo.vue')),
    );
    app.component(
      'InfiniteAuthBarrierDemo',
      defineClientDemo(() => import('./components/InfiniteAuthBarrierDemo.vue')),
    );
    app.component(
      'GraphqlCountriesDemo',
      defineClientDemo(() => import('./components/GraphqlCountriesDemo.vue')),
    );
  },
};
