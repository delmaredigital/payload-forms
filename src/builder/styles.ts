/** The builder's own styles, on top of the Payload admin's colors in light and dark. */
export const builderStyles = `
.pfb{--bg:var(--theme-bg,var(--color-bg,#fff));--input:var(--theme-input-bg,var(--color-bg,#fff));--soft:var(--theme-elevation-50,color-mix(in srgb,var(--color-bg-inverse,#2f2f2f) 5%,var(--color-bg,#fff)));--fill:var(--theme-elevation-100,color-mix(in srgb,var(--color-bg-inverse,#2f2f2f) 9%,var(--color-bg,#fff)));--line:var(--theme-elevation-150,color-mix(in srgb,var(--color-bg-inverse,#2f2f2f) 16%,var(--color-bg,#fff)));--line2:var(--theme-elevation-450,color-mix(in srgb,var(--color-bg-inverse,#2f2f2f) 61%,var(--color-bg,#fff)));--mut:var(--theme-elevation-600,color-mix(in srgb,var(--color-bg-inverse,#2f2f2f) 73%,var(--color-bg,#fff)));--ink:var(--theme-elevation-800,var(--color-bg-inverse,#2f2f2f));--strong:var(--theme-elevation-1000,var(--color-bg-inverse,#000));--inv:var(--theme-elevation-0,var(--color-bg,#fff));--blue:#0b6187;--blue-soft:#e8f3f9;--err:#a12f2f;
display:flex;flex-direction:column;min-height:560px;height:calc(100dvh - var(--pfb-top,130px));background:var(--bg);color:var(--ink);font-size:14px;line-height:1.45;border-top:1px solid var(--line)}
[data-theme=dark] .pfb{--blue:#7dccf8;--blue-soft:#132c3a;--err:#fd9a92}
.pfb--full{position:fixed;inset:0;z-index:60;height:100dvh;border:0}
.pfb *,.pfb *::before,.pfb *::after{box-sizing:border-box}
:where(.pfb) :is(h2,h3,p):where(:not(.pf *)){margin:0}
:where(.pfb) a:where(:not(.pf *,.pfb-button)){text-decoration:underline}
:where(.pfb) :is(button,input,select,textarea):where(:not(.pf *)){font:inherit;color:inherit;letter-spacing:inherit}
.pfb button{cursor:pointer}
.pfb button:disabled{cursor:default;opacity:.4}
.pfb :focus-visible:where(:not(.pf *)){outline:2px solid var(--blue);outline-offset:2px}
.pfb-icon{flex:none;fill:none;stroke:currentColor;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round}
.pfb-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 24px;border-bottom:1px solid var(--line)}
.pfb-bar__title{flex:1 1 200px;min-width:0;height:40px;padding:0 10px;margin-inline-start:-10px;border:1px solid transparent;border-radius:4px;background:none;font-size:17px!important;font-weight:600;color:var(--strong)!important;text-overflow:ellipsis}
.pfb-bar__pair{display:flex;gap:10px}
.pfb-bar__title:hover{border-color:var(--line)}
.pfb-bar__title:focus{border-color:var(--line2);outline-offset:0}
.pfb-status{color:var(--mut);padding-inline:4px;white-space:nowrap}
.pfb-status--bad{color:var(--err);white-space:normal}
.pfb-iconbutton{display:grid;place-items:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:4px;background:transparent}
.pfb-iconbutton:not(:disabled):hover{background:var(--fill)}
.pfb-iconbutton--line{width:40px;height:40px;border:1px solid var(--line)}
.pfb-button{min-height:40px;padding:0 16px;border:1px solid var(--line);border-radius:4px;background:var(--bg);font-weight:500!important;white-space:nowrap}
.pfb-button:not(:disabled):hover{border-color:var(--line2)}
.pfb-button--main{border-color:var(--strong);background:var(--strong);color:var(--inv)!important}
.pfb-link{display:inline;min-height:36px;padding:0;border:0;background:none;text-decoration:underline;text-underline-offset:2px;text-align:start}
.pfb-segments{display:flex;gap:3px;padding:3px;border-radius:4px;background:var(--fill)}
.pfb-segments button{min-height:34px;padding:4px 16px;border:0;border-radius:3px;background:transparent;color:var(--mut);font-weight:500}
.pfb-segments button[aria-pressed=true]{background:var(--bg);color:var(--strong);box-shadow:0 1px 2px rgb(0 0 0/.12)}
.pfb-segments--wide button{flex:1;padding-inline:6px}
.pfb-note{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:6px 24px;background:var(--blue-soft);color:var(--blue);border-bottom:1px solid var(--line)}
.pfb-note--bad{color:var(--err);background:var(--soft)}
.pfb-body{flex:1;min-height:0;display:grid;grid-template-columns:260px minmax(0,1fr) 340px}
.pfb-body>*{min-width:0;overflow-y:auto;overscroll-behavior:contain}
.pfb-side{padding:16px 12px 32px;border-inline-end:1px solid var(--line)}
.pfb-panel{padding:20px 20px 40px;border-inline-start:1px solid var(--line)}
.pfb-stage{background:var(--soft);padding:24px 24px 64px}
.pfb-stack{display:flex;flex-direction:column;gap:18px}
.pfb-stack>hr{width:100%;margin:2px 0;border:0;border-top:1px solid var(--line)}
.pfb-panel__head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px}
.pfb-panel h2,.pfb-side h2{font-size:16px;font-weight:600;color:var(--strong)}
.pfb-panel h3{font-size:14px;font-weight:600;color:var(--strong);margin-bottom:10px}
.pfb-panel__actions{display:flex;gap:2px}
.pfb-label{display:block;margin:0 0 6px;padding:0;font-weight:500;color:var(--ink)}
.pfb-input{display:block;width:100%;min-height:42px;margin:0;padding:9px 12px;border:1px solid var(--line);border-radius:4px;background:var(--input);line-height:1.5}
.pfb-input:hover{border-color:var(--line2)}
.pfb-input::placeholder{color:var(--mut);opacity:1}
.pfb-input[aria-invalid=true]{border-color:var(--err)}
textarea.pfb-input{resize:vertical;field-sizing:content;max-height:320px}
.pfb-select{appearance:none;padding-inline-end:34px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 18px) 55%,calc(100% - 13px) 55%;background-size:5px 5px;background-repeat:no-repeat}
.pfb-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:end}
.pfb-offered{margin:0;padding:0;max-height:220px;overflow-y:auto;list-style:none;color:var(--strong)}.pfb-offered li{padding:4px 0}.pfb-offered--waiting i{display:block;width:60%;height:12px;margin:8px 0 16px;border-radius:4px;background:var(--soft)}
.pfb-hint,.pfb-problem{margin-top:6px!important;color:var(--mut)}
.pfb-hint--indent{margin:2px 0 0 28px!important}
.pfb-problem{color:var(--err)}
.pfb-check{display:flex;align-items:center;gap:10px;min-height:32px;cursor:pointer}
.pfb-check input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--strong)}
.pfb input[type=range]{width:100%;accent-color:var(--strong)}
.pfb-page{margin-bottom:12px}
.pfb-item{position:relative;display:flex;align-items:center;gap:2px;border-radius:4px}
.pfb-item[data-on=true]{background:var(--fill)}
.pfb-item[data-dragging=true]{z-index:2;background:var(--bg);box-shadow:0 0 0 1px var(--line2),0 8px 24px rgb(0 0 0/.18)}
.pfb-item[data-dragging=true][data-blocked=true]{box-shadow:0 0 0 2px var(--err),0 8px 24px rgb(0 0 0/.18)}
.pfb-item__pick{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:40px;padding:6px 8px;border:0;border-radius:4px;background:none;text-align:start}
.pfb-item__pick:hover{background:var(--soft)}
.pfb-item[data-on=true] .pfb-item__pick:hover{background:none}
.pfb-item--page .pfb-item__pick{font-weight:600}
.pfb-item__name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.pfb-item__mark{flex:none;font-size:12px;font-weight:500;color:var(--blue)}
.pfb-item__mark--quiet{color:var(--mut)}
.pfb-item[data-hidden=true] .pfb-item__pick{color:var(--mut)}
.pfb-grip{display:grid;place-items:center;flex:none;width:24px;height:40px;padding:0;border:0;border-radius:4px;background:none;color:var(--mut);cursor:grab!important;touch-action:none}
.pfb-grip .pfb-icon{stroke-width:2}
.pfb-add{width:100%;min-height:40px;border:1px dashed var(--line2);border-radius:4px;background:none;font-weight:500}
.pfb-add:hover{border-style:solid}
.pfb-canvas{max-width:760px;margin:0 auto;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--bg)}
.pfb-canvas .pf__main{padding:36px 32px}
.pfb-canvas .pf .pf__view .pf__picture:not([data-layout=background] *){height:130px}
.pfb-tabs{display:flex;flex-wrap:wrap;gap:4px 20px;margin:0 auto 14px;max-width:760px}
.pfb-tabs button{min-height:36px;padding:0;border:0;border-bottom:2px solid transparent;background:none;color:var(--mut);font-weight:500}
.pfb-tabs button[aria-current=true]{border-color:var(--strong);color:var(--strong)}
.pfb-q{position:relative;grid-column:1/-1;margin:-10px -12px;padding:10px 12px;border-radius:8px}
.pfb-q[data-half=true]{grid-column:auto;align-self:end}
.pfb-q>.pf__item{grid-column:auto}
.pfb-q>.pfb-q__pick{position:absolute;inset:0;z-index:1;width:100%;height:100%;border:0;border-radius:8px;background:transparent}
.pfb-q:hover{box-shadow:inset 0 0 0 1px var(--pf-line)}
.pfb-q[data-on=true]{box-shadow:inset 0 0 0 2px var(--pf-mark)}
.pfb-q[data-source=true]{box-shadow:inset 0 0 0 2px var(--blue)}
.pfb-tag{display:inline-block;margin-bottom:8px;padding:3px 9px;border-radius:4px;background:var(--blue-soft);color:var(--blue);font:500 13px/1.45 var(--font-body,system-ui)}
.pfb-types{padding:14px 32px 28px;border-top:1px solid var(--line)}
.pfb-types__group{margin-top:12px}
.pfb-types__group h3{margin:0 0 6px;font-size:13px;font-weight:500;color:var(--mut)}
.pfb-types__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px}
.pfb-types__grid button{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 10px;border:0;border-radius:4px;background:var(--soft);text-align:start}
.pfb-types__grid button:hover{background:var(--fill)}
.pfb-choices__head{display:flex;justify-content:space-between}.pfb-choices__head>:last-child:not(:first-child){width:84px;margin-inline-end:80px}
.pfb-choices{display:flex;flex-direction:column;gap:6px}
.pfb-choice{display:flex;align-items:flex-start;gap:4px}
.pfb-choice .pfb-input{flex:1;min-width:0;resize:none}
.pfb-choice .pfb-choice__places{flex:0 0 84px}
.pfb-rule{margin-top:12px;padding:12px;border-radius:6px;background:var(--blue-soft);display:flex;flex-direction:column;gap:8px}
.pfb-rule .pfb-link{color:var(--blue)}
.pfb-rule__list{display:flex;flex-direction:column;padding:2px 12px;border-radius:4px;background:var(--input);border:1px solid var(--line)}
.pfb-sentence{margin-top:8px!important}
.pfb-used{margin-top:12px!important;color:var(--blue)}
.pfb-themes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 10px;margin-top:12px}
.pfb-theme{display:block;padding:0;border:0;background:none;text-align:start}
.pfb-theme__swatch{display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start;height:82px;padding:10px;border:1px solid var(--line);border-radius:6px;font-size:24px;line-height:1}
.pfb-theme__swatch span:last-child{width:34px;height:11px}
.pfb-theme[aria-pressed=true] .pfb-theme__swatch{outline:2px solid var(--strong);outline-offset:2px}
.pfb-theme__name{display:block;margin-top:6px}
.pfb-stage__tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 20px;margin:0 auto 14px}
.pfb-stage__tools .pfb-tabs{margin:0;max-width:none}
.pfb-screen{margin:0 auto;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.pfb-screen .pf{min-height:760px;display:grid}
.pfb-screen--desktop>div{width:1200px;zoom:var(--pfb-zoom,.6)}
.pfb-screen--phone{width:392px;max-width:100%;border-radius:26px;border-width:6px;border-color:var(--ink)}
.pfb-screen--phone .pf{min-height:720px}
.pfb-layouts{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px}
.pfb-layouts button{padding:6px 0;border:1px solid var(--line);border-radius:4px;background:none;font-size:12px}
.pfb-layouts button[aria-pressed=true]{border-color:var(--strong);box-shadow:inset 0 0 0 1px var(--strong)}
.pfb-layouts svg{display:block;width:40px;height:28px;margin:0 auto 4px}
.pfb-picture{position:relative;display:block;width:100%;padding:0;border:1px solid var(--line);border-radius:4px;overflow:hidden;background:var(--soft);cursor:crosshair!important}
.pfb-picture img{display:block;width:100%;max-height:220px;object-fit:contain}
.pfb-focus{position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;border:3px solid #fff;border-radius:50%;box-shadow:0 0 0 2px #000,inset 0 0 0 1.5px #000;pointer-events:none}
.pfb-kinds{margin:0;padding:0;border:0}
.pfb-kinds legend{padding:0;margin-bottom:4px;font-weight:500}
.pfb-files{margin:0;padding:0;list-style:none}
.pfb-buttons{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.pfb-gallery{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:8px}
.pfb-gallery button{padding:0;border:1px solid var(--line);border-radius:4px;overflow:hidden;background:none}
.pfb-gallery img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover}
.pfb-colors{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.pfb-color input[type=color]{display:block;width:100%;height:42px;padding:3px;border:1px solid var(--line);border-radius:4px;background:var(--input);cursor:pointer}
.pfb-contrast{display:flex;gap:8px;padding:10px 12px;border-radius:4px;background:var(--soft)}
.pfb-contrast--bad{color:var(--err)}.pfb-live:empty{margin-block-start:-18px}
.pfb-log{margin-bottom:8px;padding:10px 12px;border-radius:6px;background:var(--soft)}
.pfb-log[data-rule=true]{background:var(--blue-soft)}
.pfb-log__top{display:flex;justify-content:space-between;gap:10px;font-weight:500}
.pfb-log__top span:last-child{flex:none;font-weight:600;color:var(--mut)}
.pfb-log[data-rule=true] .pfb-log__top span:last-child{color:var(--blue)}
.pfb-log p{margin-top:2px;color:var(--mut)}
.pfb-part{border:1px solid var(--line);border-radius:4px;margin:0;padding:12px;min-width:0;display:grid;gap:10px}
.pfb-part__top{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;align-items:end}
.pfb-worth{display:grid;grid-template-columns:minmax(0,1fr) 96px;gap:8px;align-items:center;overflow-wrap:anywhere}
.pfb-copy{display:flex;gap:8px}
.pfb-copy .pfb-input{flex:1;min-width:0}
.pfb-fieldset{border:0;margin:0;padding:0;min-width:0}
.pfb-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.pfb-stored{margin:0}
.pfb-stored div{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:8px 0;border-bottom:1px solid var(--line)}
.pfb-stored dt{color:var(--mut);min-width:0}
.pfb-stored dd{margin:0;min-width:0;overflow-wrap:anywhere}
.pfb-settings{max-width:620px;margin:0 auto;padding:28px 24px 64px;width:100%}
.pfb-settings section{padding-bottom:26px;margin-bottom:26px;border-bottom:1px solid var(--line)}
.pfb-settings h2{font-size:18px;font-weight:600;color:var(--strong);margin-bottom:14px}
.pfb-menu{position:relative}.pfb-menu>button .pfb-icon{stroke-width:2.4}
.pfb-menu__list{position:absolute;z-index:20;inset-block-start:calc(100% + 4px);inset-inline-end:0;min-width:210px;padding:4px;border:1px solid var(--line2);border-radius:6px;background:var(--bg);box-shadow:0 8px 24px rgb(0 0 0/.18)}
.pfb-menu__list button{display:block;width:100%;min-height:38px;padding:6px 10px;border:0;border-radius:4px;background:none;text-align:start}
.pfb-menu__list button:is(:hover,:focus-visible){background:var(--fill)}
.pfb-danger{color:var(--err)!important}
.pfb-dialog{max-width:440px;margin:auto;padding:24px;border:1px solid var(--line2);border-radius:8px;background:var(--bg);color:var(--ink)}
.pfb-dialog::backdrop{background:rgb(0 0 0/.5)}
.pfb-dialog h2{font-size:18px;font-weight:600;color:var(--strong)}
.pfb-dialog p{margin-top:8px}
.pfb-dialog__actions{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}
.pfb-problems{margin:0;padding:12px 24px;border-bottom:1px solid var(--line);background:var(--soft);list-style:none;max-height:180px;overflow-y:auto}
.pfb-problems li{display:flex;gap:10px;align-items:baseline;padding:2px 0;color:var(--err)}
.pfb-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.pfb-start{height:auto;padding:28px 24px 64px;overflow:visible}
.pfb-start__head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:14px 24px;margin-bottom:22px}
.pfb-start__head h2{font-size:24px;font-weight:600;line-height:1.25;color:var(--strong)}
.pfb-start__head p{margin-top:4px;color:var(--mut)}
.pfb-start__tools{display:flex;flex-wrap:wrap;gap:10px}
.pfb-start__tools .pfb-input{width:220px}
.pfb-draft{display:grid;grid-template-columns:minmax(0,1fr);gap:18px 24px;margin-bottom:30px;padding:18px 20px 20px;border:1px solid var(--line);border-radius:8px;background:var(--soft)}
.pfb-draft:has(.pfb-draft__result){grid-template-columns:minmax(0,1fr) minmax(0,320px)}
.pfb-draft form>label{display:block;margin-bottom:8px;font-size:15px;font-weight:600;color:var(--strong)}
.pfb-draft textarea{min-height:104px}
.pfb-draft__result b{display:block;margin-top:10px;font-size:15px;font-weight:600;color:var(--strong)}
@media (max-width:760px){.pfb-draft:has(.pfb-draft__result){grid-template-columns:minmax(0,1fr)}}
.pfb-cards{display:grid;align-items:start;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:26px 20px}
.pfb-card{display:block;width:100%;padding:0;border:0;background:none;text-align:start}
.pfb-card__cover{position:relative;display:block;height:176px;overflow:hidden;border:1px solid var(--line);border-radius:8px}
.pfb-card__cover>div{position:absolute;inset:0 auto auto 0;width:960px;transform-origin:0 0;transform:scale(var(--pfb-scale,.3));pointer-events:none}
.pfb-cover{min-height:calc(178px / var(--pfb-scale,.3));display:grid}
.pfb-card:hover .pfb-card__cover{border-color:var(--line2)}
.pfb-card b{display:block;margin-top:10px;font-size:15px;font-weight:600;color:var(--strong)}
.pfb-card__text{display:block;color:var(--mut)}
.pfb-follow{margin:0 0 16px;padding:16px 18px 20px;border:1px solid var(--line);border-radius:8px}
.pfb-insert{max-width:220px;margin-top:8px}
.pfb-inbox{height:auto;min-height:0;display:block;border:0}
.pfb-inbox__bar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:16px 24px}
.pfb-inbox__bar>.pfb-input{width:260px}.pfb-inbox__bar>.pfb-inbox__place{width:200px}@media (min-width:761px){.pfb-inbox__bar>.pfb-input{flex:1 1 180px;max-width:260px}.pfb-inbox__bar>.pfb-inbox__place{flex:1 1 160px;max-width:200px}}.pfb-inbox__bar .pfb-status{margin-inline-end:auto}
.pfb-inbox__places{display:flex;flex-wrap:wrap;gap:6px 22px;margin:0;padding:0 24px 16px;list-style:none;color:var(--mut)}.pfb-inbox__places strong{color:var(--strong);font-weight:600}.pfb-inbox__places [data-full] strong{color:var(--err)}
.pfb-stages{display:grid;gap:8px}.pfb-stagerow{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:4px 8px;align-items:center}
.pfb-work{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.pfb-inbox__bulk .pfb-select{width:auto;min-height:32px;padding-block:4px}
.pfb-callout{padding:10px 14px;border-radius:6px;background:var(--blue-soft);color:var(--blue)}.pfb-callout strong{display:block}.pfb-callout--bad{background:var(--soft);color:var(--err)}
.pfb-testing{flex:none;align-self:center;padding:1px 8px;border:1px solid currentColor;border-radius:99px;color:var(--blue);font-size:12px;font-weight:500;white-space:nowrap}
.pfb-table td.pfb-paid{max-width:none}
.pfb-money{display:grid;gap:6px;padding:14px 16px;border:1px solid var(--line);border-radius:8px}.pfb-money__top{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}.pfb-money__top strong{color:var(--strong);font-size:16px}.pfb-money__links{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 18px}.pfb-money p{color:var(--mut)}.pfb-money p.pfb-problem{color:var(--err)}.pfb-money p:empty{display:none}.pfb-bad{color:var(--err)}
.pfb-booking{display:flex;flex-wrap:wrap;gap:6px 18px;align-items:baseline}.pfb-booking span{font-weight:600;color:var(--strong)}.pfb-booking .pfb-problem{flex-basis:100%;margin-top:0!important}
.pfb-inbox__bulk{display:flex;flex-wrap:wrap;gap:8px 18px}.pfb-note:has(.pfb-inbox__bulk)>:first-child{flex:none}
.pfb-inbox__body{display:grid;grid-template-columns:minmax(0,1fr);border-top:1px solid var(--line)}
.pfb-inbox__body--open{grid-template-columns:minmax(0,1fr) 400px}
.pfb-waiting>span{display:flex;align-items:center;gap:24px;height:44px;padding-inline:24px;border-bottom:1px solid var(--line)}.pfb-waiting>span::before,.pfb-waiting>span::after{content:'';width:150px;height:10px;border-radius:5px;background:var(--fill)}.pfb-waiting>span::after{flex:0 1 320px}.pfb-insight .pfb-waiting>span{padding:0;border:0}
.pfb-table{overflow-x:auto}
.pfb-table table{width:100%;border-collapse:collapse}
.pfb-table :is(th,td){max-width:260px;padding:11px 14px;border-bottom:1px solid var(--line);text-align:start;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pfb-table :is(th,td):first-child{width:46px;padding-inline-start:24px}
.pfb-table th{font-weight:500;color:var(--mut)}
.pfb-table tbody tr{cursor:pointer}.pfb-table tbody tr:hover{background:var(--soft)}.pfb-table tr[aria-current]{background:var(--fill)}
.pfb-table tr[data-new=true]{font-weight:600}
.pfb-table .pfb-link{font-weight:inherit;text-decoration:none}.pfb-table .pfb-link:hover{text-decoration:underline}
.pfb-removed{font-weight:400}
.pfb-detail{padding:20px 24px 40px;border-inline-start:1px solid var(--line)}
.pfb-detail h2:focus{outline:none}
.pfb-detail h2{font-size:16px;line-height:1.4;font-weight:600}
:is(.pfb-detail,.pfb-follow,.pfb-section) h3{margin:0 0 8px;font-size:15px;line-height:1.4;font-weight:600}
a.pfb-button{display:inline-flex;align-items:center;text-decoration:none;color:inherit}
.pfb-table .pfb-link{min-height:0}
.pfb-answers{margin:0}
.pfb-answers div{padding:10px 0;border-bottom:1px solid var(--line)}
.pfb-answers dt{color:var(--mut)}.pfb-answers dd{margin:2px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.pfb-pages{display:flex;align-items:center;justify-content:center;gap:16px;padding:18px}
.pfb-empty{padding:72px 24px;text-align:center}.pfb-empty h2{font-size:26px;font-weight:500;line-height:1.25;text-wrap:balance}.pfb-empty p{margin-top:6px;color:var(--mut)}
.pfb-insights{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start;padding:24px;border-top:1px solid var(--line)}
.pfb-insights>*{min-width:0}.pfb-insights__wide{grid-column:1/-1}.pfb-insights__head{margin-top:12px}
.pfb-insights h2{font-size:16px;line-height:1.4;font-weight:600;color:var(--strong)}
.pfb-insights h3{font-size:15px;line-height:1.4;font-weight:600;color:var(--strong);overflow-wrap:anywhere}
.pfb-insights .pfb-hint{margin-top:2px!important}
.pfb-insight{align-self:stretch;padding:16px 18px 20px;border:1px solid var(--line);border-radius:8px}
.pfb-bars{display:flex;flex-direction:column;gap:14px;margin:16px 0 0;padding:0;list-style:none}
.pfb-bars__text{display:flex;align-items:baseline;justify-content:space-between;gap:4px 16px}
.pfb-bars__label{min-width:0;overflow-wrap:anywhere}
.pfb-bars__count{flex:none;color:var(--mut)}.pfb-bars__count strong{color:var(--strong);font-weight:600}
.pfb-bars__track{display:block;height:8px;margin-top:6px;border-radius:4px;background:var(--fill);overflow:hidden}
.pfb-bars__track span{display:block;height:100%;border-radius:4px;background:var(--blue)}
.pfb-bars__note{display:block;margin-top:4px;color:var(--mut)}
.pfb-insight .pfb-insight__note{margin-top:14px;color:var(--mut)}
.pfb-facts{display:flex;flex-wrap:wrap;gap:8px 28px;margin:14px 0 0}
.pfb-facts dt{color:var(--mut)}.pfb-facts dd{margin:0;font-size:17px;font-weight:600;color:var(--strong)}
.pfb-insight .pfb-link{margin-top:10px}
@media (forced-colors:active){.pfb-bars__track{border:1px solid}.pfb-bars__track span{background:Highlight;forced-color-adjust:none}}
@media (max-width:960px){.pfb-insights{grid-template-columns:minmax(0,1fr);padding:16px 14px 32px}}
@media (max-width:960px){.pfb-inbox__body--open{grid-template-columns:minmax(0,1fr)}.pfb-inbox__body--open .pfb-table{display:none}.pfb-detail{border:0}.pfb-inbox:has(.pfb-inbox__body--open)>:is(.pfb-inbox__bar,.pfb-inbox__places){display:none}}
@media (max-width:760px){.pfb-inbox__bar{padding-inline:14px}.pfb-inbox__places{padding-inline:14px}.pfb-inbox__bar:has(>.pfb-button){display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.pfb-inbox__bar>:is(.pfb-input,.pfb-inbox__place){width:100%}.pfb-inbox__bar>.pfb-input,.pfb-inbox__place:nth-child(odd):has(+.pfb-input){grid-column:1/-1}.pfb-inbox__bar>.pfb-button{justify-self:end}
.pfb-table :is(th,td){padding-inline:8px}.pfb-table :is(th,td):first-child{width:36px;padding-inline-start:14px}.pfb-table td.pfb-paid{min-width:112px;white-space:normal}}
@media (max-width:1240px){.pfb-body{grid-template-columns:220px minmax(0,1fr) 300px}.pfb-stage{padding-inline:14px}}
@media (max-width:960px){
.pfb{height:auto;min-height:0}.pfb--full{height:100dvh;overflow-y:auto}
.pfb-body{display:flex;flex-direction:column}.pfb-body>*{overflow:visible;border:0;border-bottom:1px solid var(--line)}
.pfb-stage{order:0}.pfb-panel{order:1}
.pfb-bar,.pfb-note{padding-inline:14px}
}
@media (max-width:960px){.pfb-panel--early{order:1}.pfb-panel--early~*,.pfb-body:has(.pfb-panel--early)>.pfb-stage{order:2}.pfb-panel{scroll-margin-top:12px}}
@media (max-width:560px){.pfb-canvas .pf__main{padding:26px 18px}.pfb-types{padding-inline:16px}.pfb-segments button{padding-inline:11px}.pfb-bar__title{flex-basis:110px}}
`
