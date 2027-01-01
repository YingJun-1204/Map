import './native.ts';
import { initGeo } from './geo.ts';
import { createApp } from 'vue';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import './styles.css';
import App from './App.vue';

const style = document.getElementById('app-css');
function mount(){
  if (style) style.media='all';
  createApp(App).mount('#app');
}
if (style && !style.sheet) {
  let mounted=false;
  const once=()=>{if (!mounted) { mounted=true; mount(); }};
  style.addEventListener('load',once,{once:true});
  style.addEventListener('error',once,{once:true});
  setTimeout(once,1500);
} else mount();
setTimeout(initGeo, 800);
