let a = 5;
let b = a++ + ++a;
console.log(a,b);
const n=0;
console.log(n||10,n??10);
console.log("5"+2,"5"-2);
console.log("3"+4+5,3+4+"5");   
console.log("1"==1,"1"===1,null==undefined,null===undefined);
console.log("hello".indexOf("l"));
const s="javascript";
console.log(s.slice(4,8),s.toUpperCase().charAt(0));
let t="abc";
t[0]="z";
console.log(t);
console.log(0.1+0.2 === 0.3);
console.log(Number("abc"),typeof NaN);
console.log(Boolean("0"),Boolean(0),Boolean([]),Boolean(""));
const r=5>3?"yes":"no";
console.log(r);
let d=2;
switch(d){
    case 1: console.log("A");
    case 2: console.log("B");
    case 3: console.log("C");break;
    default: console.log("D");
}
const add=(a,b) =>a+b;
console.log(add(5,3));
function greet(name="Guest"){
    return "hi "+name;
}
console.log(greet(),greet("Alice"));
try{
    console.log(g());
}catch(e){
    console.log(e.name);

}
var g = function(){return 1;};
function sum(a,b){
    a+b;
}
console.log(sum(5,3));
if (true) {
    var x= 5;
    let y= 10;
}
console.log(typeof x,typeof y);
function counter() { 
     let c = 0;  
    return () => ++c; } 
const next = counter();
 next();
  next(); 
 console.log(next());
 for (var i = 0; i < 3; i++)  { 
         setTimeout(() => console.log(i), 0); 
 }
 const a1= [1, 2, 3, 4, 5]; 
 console.log(a1.splice(1, 3));
 console.log(a1);
console.log([10, 9, 1].sort());
for (let i = 1; i <= 10; i++) {
      if (i % 3 === 0) continue;  
      if (i > 7) break;  
      console.log(i);
 }
 let out = ""; 
 for (let i = 1; i <= 3; i++) {  
    for (let j = 1; j <= i; j++) 
        out += j;  
        out += "-";
     }
     console.log([1, 2, 3, 4].reduce((s, n) => s + n, 0));
     function hello() {
         console.log("Hi"); } 
         setTimeout(hello(), 1000);