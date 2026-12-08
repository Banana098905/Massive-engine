/** Grid navigation with deterministic A* and optional diagonal motion. */
export class NavigationGrid {
  constructor({ width, height, cellSize = 1, origin = [0, 0], diagonal = true } = {}) {
    if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 && cellSize > 0&&Number.isFinite(cellSize)&&origin?.length>=2&&Number.isFinite(origin[0])&&Number.isFinite(origin[1]))) throw new RangeError('NavigationGrid requires positive integer dimensions and finite origin/cellSize');
    this.width=width;this.height=height;this.cellSize=cellSize;this.origin=[origin[0],origin[1]];this.diagonal=!!diagonal;this.blocked=new Uint8Array(width*height);this.costs=new Float32Array(width*height).fill(1);this.version=0;
  }
  _index(x,z){return z*this.width+x;}
  setBlocked(x,z,value=true){if(!Number.isInteger(x)||!Number.isInteger(z)||!this._inside(x,z))return false;this.blocked[this._index(x,z)]=value?1:0;this.version++;return true;}
  setBlockedCircle(x,z,radius,value=true){if(!Number.isFinite(x+z+radius)||radius<0)return 0;const [cx,cz]=this.worldToCell(x,z),r=Math.ceil(radius/this.cellSize),rr=radius*radius;let changed=0;for(let iz=Math.max(0,cz-r);iz<=Math.min(this.height-1,cz+r);iz++)for(let ix=Math.max(0,cx-r);ix<=Math.min(this.width-1,cx+r);ix++){const p=this.cellToWorld(ix,iz);if((p[0]-x)**2+(p[1]-z)**2>rr)continue;const i=this._index(ix,iz),v=value?1:0;if(this.blocked[i]!==v){this.blocked[i]=v;changed++;}}if(changed)this.version++;return changed;}
  setCost(x,z,cost){if(!Number.isInteger(x)||!Number.isInteger(z)||!this._inside(x,z)||!(cost>=1)||!Number.isFinite(cost))return false;this.costs[this._index(x,z)]=cost;this.version++;return true;}
  _inside(x,z){return x>=0&&z>=0&&x<this.width&&z<this.height;}
  worldToCell(x,z){return [Math.floor((x-this.origin[0])/this.cellSize),Math.floor((z-this.origin[1])/this.cellSize)];}
  cellToWorld(x,z,out=[0,0]){out[0]=this.origin[0]+(x+.5)*this.cellSize;out[1]=this.origin[1]+(z+.5)*this.cellSize;return out;}
  /** Array endpoints are [cellX,cellZ]; object endpoints use world-space {x,z}. */
  findPath(start,goal,{maxVisited=this.width*this.height,smooth=false}={}){
    if(!(Number.isInteger(maxVisited)&&maxVisited>0))throw new RangeError('maxVisited must be a positive integer');
    let [sx,sz]=Array.isArray(start)?start:this.worldToCell(start.x,start.z),[gx,gz]=Array.isArray(goal)?goal:this.worldToCell(goal.x,goal.z);
    if(![sx,sz,gx,gz].every(Number.isInteger))return null;
    if(!this._inside(sx,sz)||!this._inside(gx,gz)||this.blocked[this._index(sx,sz)]||this.blocked[this._index(gx,gz)])return null;
    const n=this.width*this.height,g=new Float64Array(n).fill(Infinity),prev=new Int32Array(n).fill(-1),closed=new Uint8Array(n),heap=[];const si=this._index(sx,sz),gi=this._index(gx,gz);g[si]=0;
    const h=(x,z)=>this.diagonal?Math.max(Math.abs(gx-x),Math.abs(gz-z))+(Math.SQRT2-1)*Math.min(Math.abs(gx-x),Math.abs(gz-z)):Math.abs(gx-x)+Math.abs(gz-z);
    const push=(i,f)=>{heap.push([i,f]);let k=heap.length-1;while(k){const p=(k-1)>>1;if(heap[p][1]<=f)break;heap[k]=heap[p];k=p;}heap[k]=[i,f];};
    const pop=()=>{const top=heap[0],last=heap.pop();if(heap.length){let k=0;while(k*2+1<heap.length){let c=k*2+1;if(c+1<heap.length&&heap[c+1][1]<heap[c][1])c++;if(heap[c][1]>=last[1])break;heap[k]=heap[c];k=c;}heap[k]=last;}return top;};
    push(si,h(sx,sz));let visited=0;const dirs=this.diagonal?[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]]:[[-1,0],[1,0],[0,-1],[0,1]];
    while(heap.length&&visited++<maxVisited){const [i]=pop();if(closed[i])continue;if(i===gi)break;closed[i]=1;const x=i%this.width,z=(i/this.width)|0;for(const [dx,dz] of dirs){const xx=x+dx,zz=z+dz;if(!this._inside(xx,zz))continue;const j=this._index(xx,zz);if(this.blocked[j]||closed[j])continue;if(dx&&dz&&(this.blocked[this._index(x+dx,z)]||this.blocked[this._index(x,z+dz)]))continue;const ng=g[i]+(dx&&dz?Math.SQRT2:1)*this.costs[j];if(ng<g[j]){g[j]=ng;prev[j]=i;push(j,ng+h(xx,zz));}}}
    if(si!==gi&&prev[gi]<0)return null;const cells=[];for(let i=gi;i>=0;i=prev[i]){cells.push([i%this.width,(i/this.width)|0]);if(i===si)break;}cells.reverse();const route=smooth?this._smoothCells(cells):cells;return route.map(c=>this.cellToWorld(c[0],c[1]));
  }
  _lineClear(a,b){let x=a[0],z=a[1],dx=Math.abs(b[0]-x),dz=Math.abs(b[1]-z),sx=x<b[0]?1:-1,sz=z<b[1]?1:-1,err=dx-dz;for(;;){if(!this._inside(x,z))return false;const i=this._index(x,z);if(this.blocked[i]||this.costs[i]>1)return false;if(x===b[0]&&z===b[1])return true;const e=2*err,oldX=x,oldZ=z;if(e>-dz){err-=dz;x+=sx;}if(e<dx){err+=dx;z+=sz;}if(x!==oldX&&z!==oldZ&&(this.blocked[this._index(x,oldZ)]||this.blocked[this._index(oldX,z)]))return false;}}
  _smoothCells(path){if(path.length<3)return path;const out=[path[0]];let anchor=0;while(anchor<path.length-1){let next=path.length-1;while(next>anchor+1&&!this._lineClear(path[anchor],path[next]))next--;out.push(path[next]);anchor=next;}return out;}
  clear(){this.blocked.fill(0);this.costs.fill(1);this.version++;return this;}
  serialize(){return {version:1,width:this.width,height:this.height,cellSize:this.cellSize,origin:this.origin.slice(),diagonal:this.diagonal,blocked:Array.from(this.blocked),costs:Array.from(this.costs)};}
  static restore(s){if(!s||s.version!==1||!Number.isInteger(s.width)||!Number.isInteger(s.height)||!Array.isArray(s.blocked)||!Array.isArray(s.costs)||s.blocked.length!==s.width*s.height||s.costs.length!==s.width*s.height)throw new TypeError('Invalid navigation grid save');const g=new NavigationGrid(s);for(let i=0;i<s.blocked.length;i++){if(s.blocked[i]!==0&&s.blocked[i]!==1)throw new RangeError('Invalid blocked cell data');if(!(s.costs[i]>=1)||!Number.isFinite(s.costs[i]))throw new RangeError('Invalid navigation cost data');}g.blocked.set(s.blocked);g.costs.set(s.costs);return g;}
}
