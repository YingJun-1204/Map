import { execFileSync } from 'node:child_process';
execFileSync('rustc',['--edition=2021','--crate-type=cdylib','--target=wasm32-unknown-unknown','-O','-C','strip=symbols','geo.rs','-o','../client/public/manji-geo.wasm'], { cwd:import.meta.dirname, stdio:'inherit' });
