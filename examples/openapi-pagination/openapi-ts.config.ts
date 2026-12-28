import { defineConfig } from '@hey-api/openapi-ts';
import { defineConfig as effectorRefetch } from 'effector-refetch/openapi';

export default defineConfig({
  input: './openapi.json',
  output: './src/api',
  plugins: [
    '@hey-api/client-fetch',
    effectorRefetch({
      infinite: {
        getNextPageParam: ({ pageParam }) => ({
          module: '../pagination',
          name: pageParam === 'cursor' ? 'byNextCursor' : 'byNextPage',
        }),
      },
    }),
  ],
});
