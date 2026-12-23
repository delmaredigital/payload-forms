/** The form's styles. `<PayloadForm>` adds them once per page; `styles={false}` leaves that to you. */
export const formStyles = `
.pf{container-type:inline-size;position:relative;isolation:isolate;overflow-wrap:break-word;background:var(--pf-bg);color:var(--pf-text);font-family:var(--pf-body-font);font-size:1.0625rem;line-height:1.5;text-align:start;-webkit-text-size-adjust:100%}
.pf:has(.pf__picture){overflow:hidden}
.pf *,.pf *::before,.pf *::after{box-sizing:border-box}
.pf--full{min-height:100vh;min-height:100svh;display:grid}
.pf__view{display:grid;grid-template-columns:minmax(0,1fr);min-height:inherit}
.pf__view:has(>.pf__picture):not([data-layout=background]){grid-template-rows:auto 1fr}
.pf__view:has(>.pf__picture):not([data-layout=background]) .pf__column{margin-block:0}
.pf__picture{position:relative;min-height:0;overflow:hidden;background:var(--pf-soft)}
.pf__picture img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.pf__view[data-layout=top] .pf__picture{height:clamp(150px,32cqi,340px)}
.pf__view[data-layout=left] .pf__picture,.pf__view[data-layout=right] .pf__picture{height:clamp(150px,44cqi,260px)}
.pf__view[data-layout=background]:has(>.pf__picture){--pf-muted:var(--pf-text)}
.pf__view[data-layout=background] .pf__picture{position:absolute;inset:0;z-index:-1}
.pf__view[data-layout=background] .pf__picture::after{content:"";position:absolute;inset:0;background:var(--pf-bg);opacity:var(--pf-shade)}
.pf__main{display:flex;flex-direction:column;min-width:0;padding:var(--pf-space-block,clamp(24px,5cqi,56px)) var(--pf-space-inline,clamp(20px,6cqi,72px))}
.pf__column{width:100%;max-width:var(--pf-width,600px);margin:auto}
.pf--full .pf__main{min-height:100%}
.pf__logo{display:block;width:auto;height:44px;max-width:220px;object-fit:contain;object-position:0 50%;margin-bottom:28px}
[dir=rtl] .pf__logo{object-position:100% 50%}
.pf__progress{height:4px;border-radius:4px;background:var(--pf-soft);overflow:hidden;margin-bottom:28px}
.pf__progress>span{display:block;height:100%;border-radius:4px;background:var(--pf-mark);transition:width .3s ease}
.pf__step{outline:none}
.pf__title{margin:0;font-family:var(--pf-heading-font);font-size:clamp(1.6rem,1.15rem + 2cqi,2.25rem);line-height:1.18;font-weight:650;letter-spacing:-.012em;text-wrap:balance;color:inherit}
.pf__title--hero{font-size:clamp(2rem,1.3rem + 3.6cqi,3.4rem);line-height:1.08}
.pf__title--kicker{font-family:var(--pf-body-font);font-size:1rem;font-weight:600;letter-spacing:0;color:var(--pf-muted)}
.pf__prose{color:inherit;text-wrap:pretty;white-space:pre-line}
.pf__prose p,.pf__prose ul{margin:0 0 .75em;padding:0}
.pf__prose ul{padding-inline-start:1.25em;list-style:disc;white-space:normal}
.pf__prose>:last-child{margin-bottom:0}
.pf a:not(.pf__button){color:inherit;text-decoration:underline;text-underline-offset:.16em}
.pf__title+.pf__prose{margin-top:12px}
.pf__screen .pf__prose{font-size:1.15rem;max-width:52ch}
.pf__items{display:grid;grid-template-columns:minmax(0,1fr);gap:26px 20px}
.pf__title+.pf__items,.pf__prose+.pf__items{margin-top:28px}
.pf__title--kicker+.pf__items{margin-top:12px}
.pf__item{min-width:0;border:0;margin:0;padding:0}
.pf__label{display:block;width:100%;padding:0;margin:0;font:inherit;font-weight:600;color:inherit}
.pf__mark{font-weight:400;color:var(--pf-muted)}
.pf__help{margin-top:2px;color:var(--pf-muted);font-size:1rem}
.pf__control{margin-top:10px}
.pf[data-display=question] .pf__items>.pf__item .pf__label{font-family:var(--pf-heading-font);font-size:clamp(1.35rem,1.05rem + 1.5cqi,1.85rem);line-height:1.22;letter-spacing:-.01em;text-wrap:balance}
.pf[data-display=question] .pf__items>.pf__item--half .pf__label{font-size:1.15rem}
.pf[data-display=question] .pf__control{margin-top:18px}
.pf__input{display:block;width:100%;min-height:50px;margin:0;padding:11px 14px;border:1px solid var(--pf-line);border-radius:var(--pf-radius);background:var(--pf-field);color:var(--pf-text);font:inherit;font-size:max(1rem,16px);line-height:1.5;appearance:none;-webkit-appearance:none;box-shadow:none}
textarea.pf__input{min-height:128px;resize:vertical;field-sizing:content;border-radius:min(var(--pf-radius),14px)}
select.pf__input{padding-inline-end:42px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 21px) 55%,calc(100% - 15px) 55%;background-size:6px 6px;background-repeat:no-repeat}
[dir=rtl] select.pf__input{background-position:15px 55%,21px 55%}
.pf__input::placeholder{color:var(--pf-muted);opacity:1}
.pf__input[aria-invalid=true]{border-color:var(--pf-error);box-shadow:inset 0 0 0 1px var(--pf-error)}
.pf :is(.pf__input,.pf__button,.pf__link,a):focus-visible,.pf__choice:has(input:focus-visible),.pf__star:has(input:focus-visible){outline:3px solid var(--pf-mark);outline-offset:2px}
.pf__choices{display:grid;gap:10px}
.pf__drop{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:112px;padding:20px 16px;border:1px dashed var(--pf-line);border-radius:min(var(--pf-radius),14px);background:var(--pf-field);text-align:center;cursor:pointer}
.pf__drop input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.pf__drop[data-over=true]{border-style:solid;border-color:var(--pf-mark)}
.pf__drop:has(input:focus-visible){outline:3px solid var(--pf-mark);outline-offset:2px}
.pf__drop-text{font-weight:600}
.pf__drop .pf__help{margin:0;font-size:.875em}
.pf__file-list{display:grid;gap:8px;margin:0;padding:0;list-style:none}
.pf__drop+.pf__file-list{margin-top:10px}
.pf__file-list li{display:flex;align-items:center;gap:12px;min-height:50px;padding:4px 4px 4px 14px;border:1px solid var(--pf-line);border-radius:min(var(--pf-radius),14px);background:var(--pf-field)}
.pf__file-list .pf__help{flex:none;margin:0;font-size:.875em}
.pf__file-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pf__file-list button{flex:none;width:42px;height:42px;padding:0;border:0;border-radius:var(--pf-radius);background:none;color:inherit;font:inherit;font-size:22px;line-height:1;cursor:pointer}
.pf__file-list button:focus-visible{outline:3px solid var(--pf-mark);outline-offset:-3px}
.pf__sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.pf__choice{position:relative;display:flex;align-items:flex-start;gap:12px;min-height:50px;padding:12px 14px;border:1px solid var(--pf-line);border-radius:var(--pf-radius);background:var(--pf-field);cursor:pointer}
.pf__choice:hover{border-color:var(--pf-text)}
.pf__choice:has(input:checked){border-color:var(--pf-mark);box-shadow:inset 0 0 0 1px var(--pf-mark)}
.pf__choice input{flex:none;width:20px;height:20px;margin:2px 0 0;accent-color:var(--pf-mark)}
.pf__choice span{min-width:0;overflow-wrap:anywhere}
.pf__link{justify-self:start;min-height:32px;padding:4px 0;border:0;background:none;color:var(--pf-muted);font:inherit;font-size:.95em;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.pf__left{color:var(--pf-muted);font-size:.9em}
.pf__choice[data-full]{cursor:not-allowed;background:var(--pf-soft);color:var(--pf-muted)}
.pf__choice[data-full]:hover{border-color:var(--pf-line)}
.pf__sum{display:block;margin-top:6px;font-size:1.5em;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.pf__places{margin:0 0 20px;color:var(--pf-muted)}
.pf__rating{display:flex;flex-wrap:wrap;gap:8px}
.pf__star{position:relative;display:grid;place-items:center;width:48px;height:48px;cursor:pointer;border-radius:var(--pf-radius)}
.pf__star input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.pf__star svg{width:38px;height:38px;fill:none;stroke:var(--pf-line);stroke-width:1.5;stroke-linejoin:round}
.pf__star[data-on=true] svg{fill:var(--pf-mark);stroke:var(--pf-mark)}
.pf__star--number{border:1px solid var(--pf-line);background:var(--pf-field);font-weight:600}
.pf__star--number:has(input:checked){background:var(--pf-accent);border-color:var(--pf-mark);color:var(--pf-on-accent)}
.pf__ends{display:flex;justify-content:space-between;gap:20px;margin-top:6px;color:var(--pf-muted);font-size:1rem}
.pf__parts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.pf__part{display:block;font-size:1rem;color:var(--pf-muted)}
.pf__part .pf__input{margin-top:4px}
.pf__part--wide{grid-column:1/-1}
.pf__error{display:flex;gap:8px;margin:8px 0 0;color:var(--pf-error);font-size:1rem;font-weight:500}
.pf__notice{margin:24px 0 0;padding:12px 14px;border:1px solid var(--pf-error);border-radius:var(--pf-radius);background:var(--pf-field);color:var(--pf-text)}
.pf__due{margin:28px 0 0;font-weight:600}
.pf__due:empty{display:none}
.pf__due+.pf__actions{margin-top:16px}
.pf__due .pf__test{display:block;margin-top:2px}
.pf__test{margin:20px 0 0;color:var(--pf-muted);font-size:1rem;font-weight:400}
.pf__paid{margin:20px 0 0;font-weight:600}
.pf__statement[data-align=center]{text-align:center}
.pf__statement .pf__heading{margin:0;font-family:var(--pf-heading-font);font-weight:650;line-height:1.25;font-size:1.3rem;text-wrap:balance}
.pf__statement[data-size=small] .pf__heading{font-size:1.0625rem}
.pf__statement[data-size=large] .pf__heading{font-size:clamp(1.6rem,1.2rem + 1.8cqi,2.1rem);line-height:1.18}
.pf__statement .pf__prose{margin-top:6px}
.pf__figure{margin:0}
.pf__figure img,.pf__figure video{display:block;width:100%;height:auto;max-height:460px;object-fit:cover;border-radius:var(--pf-radius)}
.pf__figure iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:var(--pf-radius);background:#000}
.pf__actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-top:32px}
.pf__button{display:inline-flex;align-items:center;justify-content:center;min-height:52px;margin:0;padding:12px 28px;border:1px solid var(--pf-accent);border-radius:var(--pf-button-radius);background:var(--pf-accent);color:var(--pf-on-accent);font:inherit;font-weight:650;line-height:1.3;text-decoration:none;cursor:pointer;appearance:none}
.pf__button:hover{filter:brightness(1.08)}
.pf__button[aria-disabled=true]{opacity:.65;cursor:progress}
.pf__button--quiet{border-color:var(--pf-line);background:transparent;color:var(--pf-text)}
.pf__button--quiet:hover{border-color:var(--pf-text);filter:none}
.pf__trap{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@container (min-width:560px){
.pf__items{grid-template-columns:repeat(2,minmax(0,1fr))}
.pf__item{grid-column:1/-1}
.pf__item--half{grid-column:auto;align-self:end}
.pf__items:has(.pf__error) .pf__item--half{align-self:start}
}
@container (min-width:800px){
.pf__view[data-layout=left]{grid-template-columns:minmax(0,5fr) minmax(0,6fr)}
.pf__view[data-layout=right]{grid-template-columns:minmax(0,6fr) minmax(0,5fr)}
.pf__view[data-layout=right] .pf__picture{order:1}
.pf .pf__view:is([data-layout=left],[data-layout=right]):has(>.pf__picture){grid-template-rows:minmax(0,1fr)}
.pf .pf__view:is([data-layout=left],[data-layout=right]):has(>.pf__picture) .pf__column{margin-block:auto}
.pf__view[data-layout=left] .pf__picture,.pf__view[data-layout=right] .pf__picture{height:auto;min-height:100%}
}
@media (prefers-reduced-motion:no-preference){
.pf[data-motion=true] .pf__step{animation:pf-in .28s ease-out}
@keyframes pf-in{from{opacity:0;transform:translateY(10px)}}
}
@media (forced-colors:active){
.pf__choice:has(input:checked),.pf__star:has(input:checked){outline:2px solid Highlight}
.pf__star[data-on=true] svg{fill:Highlight}
}
`
