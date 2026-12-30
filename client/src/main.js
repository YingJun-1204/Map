import './native.ts';
import { initGeo } from './geo.ts';
import { createApp } from 'vue';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import './styles.css';
import App from './App.vue';

createApp(App).mount('#app');
setTimeout(initGeo, 800);