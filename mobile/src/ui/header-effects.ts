import { createContext } from 'react';

/** 原生模糊采样仅允许在当前页面且原生转场结束后运行。 */
export const HeaderEffectsContext = createContext(true);
