import { createSignal } from 'solid-js';

// Active ribbon tab. 'home' is shown on launch.
export const [activeTab, setActiveTab] = createSignal('home');

// The page of the File menu that is open (Backstage.jsx), '' when it is closed.
export const [filePage, setFilePage] = createSignal('');
