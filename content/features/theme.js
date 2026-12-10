let bottomBarObserver = null;
const BOTTOM_BAR_STYLE_ID = 'fp-tools-bottom-bar-style';
const THEME_OVERRIDE_STYLE_ID = 'fp-tools-theme-override';

function applyDropupClassForBottomBar() {
    const dropdowns = document.querySelectorAll('#header .navbar-nav > li.dropdown');
    dropdowns.forEach(dd => {
        dd.classList.add('dropup');
    });
    const mobileDropdowns = document.querySelectorAll('#navbar li.dropdown');
     mobileDropdowns.forEach(dd => {
        dd.classList.add('dropup');
    });
}

function enableBottomBar() {
    if (document.getElementById(BOTTOM_BAR_STYLE_ID)) return;

    const styleEl = document.createElement('style');
    styleEl.id = BOTTOM_BAR_STYLE_ID;
    styleEl.textContent = `
        body { padding-bottom: 65px !important; padding-top: 0 !important; }
        #header { top: auto !important; bottom: 0 !important; border-top: 1px solid #e4e4e4; border-bottom: none !important; position: fixed; width: 100%; z-index: 1040; }
        .navbar-default { border-color: rgba(0,0,0,0) !important; }
        #header .navbar-default { border-top: 1px solid #e4e4e466; border-bottom: none !important; }
        #header .dropup .dropdown-menu { top: auto !important; bottom: calc(100% - 1px); margin-top: 0; margin-bottom: 7px; box-shadow: 0 -4px 12px rgba(0,0,0,.175); border-radius: 4px; }
        .navbar-form .dropdown-autocomplete { top: auto !important; bottom: 100% !important; border-bottom: none !important; border-top: 1px solid #e4e4e4 !important; box-shadow: 0 -4px 12px rgba(0,0,0,.175); border-radius: 4px 4px 0 0; }
        @media (max-width: 991px) {
            #navbar.in, #navbar.collapsing { top: auto; bottom: 100%; position: absolute; right: 1px; left: auto; width: 240px; margin-bottom: 12px; border-radius: 4px; }
            .navbar-collapse { max-height: calc(100vh - 80px); }
        }
    `;
    document.head.appendChild(styleEl);

    applyDropupClassForBottomBar();

    bottomBarObserver = new MutationObserver((mutationsList) => {
        for(const mutation of mutationsList) {
            if (mutation.type === 'childList' && document.querySelector('#header li.dropdown:not(.dropup)')) {
                applyDropupClassForBottomBar();
            }
        }
    });

    const ensureHeaderExists = setInterval(() => {
        const header = document.getElementById('header');
        if (header) {
            clearInterval(ensureHeaderExists);
            applyDropupClassForBottomBar();
            bottomBarObserver.observe(header, { childList: true, subtree: true });
        }
    }, 100);
}

function disableBottomBar() {
    const styleEl = document.getElementById(BOTTOM_BAR_STYLE_ID);
    if (styleEl) styleEl.remove();

    document.body.style.paddingBottom = '';

    if (bottomBarObserver) {
        bottomBarObserver.disconnect();
        bottomBarObserver = null;
    }

    const dropdowns = document.querySelectorAll('#header .dropup');
    dropdowns.forEach(dd => dd.classList.remove('dropup'));
}

async function applyHeaderPosition() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get(['fpToolsTheme']);
    const position = fpToolsTheme.headerPosition || 'top';

    if (position === 'bottom') {
        enableBottomBar();
    } else {
        disableBottomBar();
    }
}

const GOOGLE_FONTS = ['Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Source Sans Pro'];
const DEFAULT_THEME = {
    bgColor1: '#ff6d15',
    bgColor2: '#f4cf78',
    containerBgColor: '#0b0b0b',
    containerBgOpacity: 1,
    textColor: '#f0f0f0',
    linkColor: '#2d6bb3',
    bgImage: null,
    font: 'Helvetica Neue',
    bgBlur: 0,
    bgBrightness: 100,
    borderRadius: 8,
    enableCircleCustomization: false,
    showCircles: true,
    circleSize: 100,
    circleOpacity: 100,
    circleBlur: 0,
    enableImprovedSeparators: false,
    headerPosition: 'top',
    enableGlassmorphism: false,
    glassmorphismBlur: 10,
    enableCustomScrollbar: false,
    scrollbarThumbColor: '#555555',
    scrollbarTrackColor: '#222222',
    scrollbarWidth: 8,
    // Прозрачное меню FunPay Tools
    menuTransparent: false,
    menuTintColor: '#2a1033',   // тёмно-пурпурный
    menuOpacity: 3,             // %
    menuBlurEnabled: true,
    menuBlur: 8,                // px
    // Контур тексту
    textOutlineEnabled: false,
    textOutlineColor: '#000000',
    textOutlineWidth: 1         // px
};

function hexToRgba(hex, alpha) {
    let r = 0, g = 0, b = 0;
    if (hex.length == 4) {
        r = "0x" + hex[1] + hex[1];
        g = "0x" + hex[2] + hex[2];
        b = "0x" + hex[3] + hex[3];
    } else if (hex.length == 7) {
        r = "0x" + hex[1] + hex[2];
        g = "0x" + hex[3] + hex[4];
        b = "0x" + hex[5] + hex[6];
    }
    return `rgba(${+r},${+g},${+b},${alpha})`;
}

function manageFontImports(settings) {
    const fontStyleId = 'fp-tools-google-fonts';
    let styleEl = document.getElementById(fontStyleId);
    const font = settings.font;
    const isGoogleFont = GOOGLE_FONTS.includes(font);
    const newContent = isGoogleFont ? `@import url('https://fonts.googleapis.com/css2?family=${font.replace(/ /g, '+')}:wght@400;700&display=swap');` : '';

    if (!styleEl) {
        styleEl = createElement('style', { id: fontStyleId });
        document.head.appendChild(styleEl);
    }

    if (styleEl.textContent !== newContent) {
        styleEl.textContent = newContent;
    }
}

function getCustomThemeCss(settings) {
    const bgImageUrl = settings.bgImage ? `url(${settings.bgImage})` : 'url(https://i.ibb.co/ZpS0d56R/PH6-UEvp-Kn-KI.jpg)';
    const containerBgRgba = hexToRgba(settings.containerBgColor, settings.containerBgOpacity);

    let baseCss = `
        body::before {
            content: ''; position: fixed; left: 0; top: 0; width: 100vw; height: 100vh;
            background: ${bgImageUrl} no-repeat center center fixed;
            background-size: cover;
            filter: blur(${settings.bgBlur}px) brightness(${settings.bgBrightness}%);
            z-index: -1;
            will-change: transform; /* Оптимизация для скролла */
            transform: translateZ(0); /* Форсируем GPU-слой */
        }
        .wrapper-content, .wrapper-footer, body, .wrapper, .content-orders, .bg-light-color #header, .bg-light-color #footer, .wrapper-footer { background: transparent !important; }
        .wrapper-content, .wrapper-footer { background-color: rgba(0,0,0,0.4) !important; }
        body { font-family: '${settings.font}', Helvetica Neue, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.428571429; color: #TEXT_COLOR# }
        .profile-cover-img { background-clip: border-box; background: url(https://funpay.com/img/layout/profile-header.jpg) no-repeat center bottom; background-size: 100% auto } .profile-cover { overflow: unset } .media-user-name { color: #TEXT_COLOR# } .media-user-name a { color: #fff } .bg-light-color { background-color: #fff0 } header { background: rgba(0,0,0,0.08) !important } .game-title a { color: #ACCENT_COLOR#; text-decoration: none } .navbar-right.logged .dropdown-menu { border-radius: 8px } .user-link-name { color: #ACCENT_COLOR# } .product-page .page-content { background-color: #0009; border-radius: 10px; margin-top: 12px; margin-bottom: 20px; padding: 20px } .chat-btn-image { background-color: #ff6d1500; border: 0px; color: #fff } .chat-btn-image:hover { background-color: transparent; border: 0px; color: #fff } .chat-btn-image:focus { background-color: transparent; border: 0px; color: #fff } .btn-default:active:hover, .btn-default:active:focus, .btn-default:active.focus, .btn-default.active:hover, .btn-default.active:focus, .btn-default.active.focus { color: #fff; background-color: #ff6d1500; border: 0px } .fa-info-circle:before { filter: brightness(0) invert(1) } .chat-form-input .form-group { transform: translate(-10px); width: 103% } .tc.table-hover .tc-item.transaction-status-waiting { background-color: #b17f2e94 } .tc.table-hover .tc-item.transaction-status-waiting:hover { background-color: #b37f2abf } .tc-finance .tc-header>div, .tc-finance .tc-item>div { border-bottom: #505050 1px solid; border-top: #505050 0px solid } .tc.table-hover .tc-item.info { background-color: #1f508994 } .tc.table-hover .tc-item.info:hover { background-color: #1f5089bf } .tc.table-hover .tc-item:hover { background-color: ${containerBgRgba} } .navbar-default .navbar-nav>.active>a, .navbar-default .navbar-nav>.active>a:hover, .navbar-default .navbar-nav>.active>a:focus { color: #LINK_COLOR#; font-weight: 700; background-color: #0000 } .counter-list .counter-item { background: #14141480; border: 0px solid #feff00; border-radius: 20px; outline: 0 } .content-with-cd-wide { background: ${containerBgRgba}; border-radius: 10px } a.tc-item { color: #TEXT_COLOR#; text-decoration: none } .cd { position: relative; z-index: 100; border-radius: 50%; width: 700px; height: 700px; filter: brightness(.8); border: 0px } a.cd-satellite { transform: translate(-25px) } .offer { background: ${containerBgRgba}; padding: 20px; border-radius: 10px } .tc { background-color: ${containerBgRgba}; border-radius: 10px } .tc-finance { border-top: 0px solid #322f34; border-bottom: #322f34 0px solid; border-left: #322f34 0px solid; border-right: #322f34 0px solid; border-radius: 10px } .modal-content { background-color: ${containerBgRgba}; border: 0px solid #999; border-radius: 10px; -webkit-box-shadow: 0 3px 9px rgba(0, 0, 0, .5); box-shadow: 0 3px 9px #00000080; background-clip: padding-box; outline: 0 } label.control-label { color: #ffba4cc4 } .counter-item { background: #0b0b0b90; color: #TEXT_COLOR# } .counter-item:hover, .counter-item:focus, .counter-item:active, .counter-item:active:hover { background: #0b0b0bad; color: #TEXT_COLOR# } .counter-item.active { background: ${containerBgRgba}; color: #fff } .counter-item.active:hover, .counter-item.active:focus, .counter-item.active:active, .counter-item.active:active:hover { background: #101010; color: #fff } .form-control-box { background: transparent; border: 1px solid #fff; border-radius: 10px } h5, .h5, .form-group>label { color: #fff } .bootstrap-select .dropdown-menu.inner { background-color: #0f0f0f } .lot-field .lot-field-radio-box button { background-color: #161617; color: #fbfbfb } .lot-field .lot-field-radio-box button:hover { color: #fff; background-color: #1b1b1b } .btn-dark { background-color: #222; border-radius: 10px; border-color: #fff } .btn-gray:hover { background-color: #2a5590; color: #fff; border-radius: 10px; border-color: #2a5590 } .chat-promo { border-radius: 10px; border: 0px; background: #00000073; transform: translate(-10px) } .dropdown-menu { background-color: #0f0f0f; border-radius: 8px } .navbar-default { border-color: #e4e4e466 } .chat-form-btn .btn-round { background-color: #cbcbcb1f; color: #fff; border-radius: 100px; border: 0px } .chat-form-btn .btn-round:hover { background-color: #3466a1; color: #fff } .chat-img { border-radius: 8px } .btn-danger { border: 0px; border-radius: 8px } .btn-gray { background-color: #3466a1; border-radius: 8px; color: #fff; border: 0px } .btn-primary { border: 0px solid #fff; border-radius: 8px; background-color: #PRIMARY_COLOR#; color: #fff } .btn-primary:hover, .btn-primary:focus, .btn-primary:active, .btn-primary:active:hover, .btn-primary:active:focus, .btn-primary[disabled]:hover, .btn-primary[disabled]:focus, .btn-primary[disabled]:active, .btn-primary[disabled]:active:hover, .btn-primary[disabled]:active:focus { background-color: #1a3d6e; color: #fff } .btn-default { border: 0px solid #fff; border-radius: 8px; background-color: #PRIMARY_COLOR#60; color: #fff } .btn-default:hover, .btn-default:focus, .btn-default:active, .btn-default:active:hover, .btn-default:active:focus, .btn-default[disabled]:hover, .btn-default[disabled]:focus, .btn-default[disabled]:active, .btn-default[disabled]:active:hover, .btn-default[disabled]:active:focus { border: 0px solid #1e4f8700; background-color: #PRIMARY_COLOR#; color: #fff } .bg-light-style .btn-default { background-color: transparent; border: 0px; color: #fff } .block-info { color: #ffffffd9 } .navbar-form .form-control { background-color: transparent } .logo-color, .footer-block-als { filter: brightness(0) invert(1) } .nav-abc ul .active a, .nav-abc ul .active a:hover, .nav-abc ul .active a:focus { text-decoration: none; cursor: default; color: #ACCENT_COLOR# } .nav-abc .nav>li>a:hover, .nav-abc .nav>li>a:focus { text-decoration: none; cursor: default; color: #ACCENT_COLOR# } a:focus { text-decoration: none; cursor: default; color: #fff } .list-inline>li:after { content: " ·"; color: #919191 } .media-user.style-circle .avatar-photo:after { background: #a6a6a6; border: 3px solid ${containerBgRgba} } .counter-list-wide { padding-bottom: 20px; padding-top: 20px } .dropdown-menu>li+li, .dropdown-menu .dropdown-menu>li { border-top: #6a6a6a70 1px solid; border: 0px } .dropdown-menu>li:first-child>a { border-radius: 8px 8px 0 0 } .dropdown-menu>li:last-child>a { border-radius: 0 0 8px 8px } .navbar-nav>li>.dropdown-menu, .dropdown-menu, .nav-tabs .dropdown-menu { border-radius: 8px } .navbar-default .navbar-nav>li>a { color: #TEXT_COLOR# } .navbar-default .navbar-nav>li>a:hover, .navbar-default .navbar-nav>li>a:focus { color: #ddd } .ajax-alert { border-radius: 10px } .navbar-default { background-color: transparent } .offer-tc-container { border-top: #ff0000 0px solid } .tc:not(.tc-selling):not(.tc-finance) .tc-item>div { border-top: #505050 1px solid } .review-container { border-top: #505050 1px solid } a:hover { color: #ACCENT_COLOR#; text-decoration: underline; } a.tc-item:hover, a.tc-item:hover div, a.tc-item:hover .tc-desc-text, a.tc-item:hover .tc-server { color: #TEXT_COLOR#; text-decoration: none; } .panel { background-color: #423e3e } .contact-item:hover { background: #4040956b } a { color: #LINK_COLOR#; text-decoration: none } .panel-default>.panel-heading { background-color: #292929; border-color: #2d2d2d61 } .tc.table-hover .tc-item.warning { background-color: #b17f2e94 } .tc.table-hover .tc-item.warning:hover { background-color: #b37f2abf } .tc.table-hover .tc-item { background-color: ${containerBgRgba} } .tc.table-hover a.tc-item:hover { background-color: #1b1b1b } .chat-not-selected .chat-message-container { border-top: 0px solid #fff } .chat-not-selected .chat-message-container { border-bottom: 0px solid #fff } .chat-message-container { border-left: 0px solid #fff; border-right: 0px solid #fff } .dropdown-menu>li>a:hover, .dropdown-menu>li>a:focus { color: #fff; background-color: #292828 } .navbar-nav>li>.dropdown-menu>.active>a { background: #LINK_COLOR#85; color: #fff } .navbar-nav>li>.dropdown-menu>.active>a:hover { background: #LINK_COLOR#b5 } .navbar-default .navbar-nav>.open>a, .navbar-default .navbar-nav>.open>a:hover, .navbar-default .navbar-nav>.open>a:focus { color: #LINK_COLOR# } .btn-default:active, .btn-default.active, .open>.btn-default.dropdown-toggle { color: #4384d0; background-color: #ff6c1130; border-color: red } .contact-item-message { color: #ffffff73 } .contact-item.active { background: #6f6dff90; color: #ffffffd4 } .contact-item.active:hover, .contact-item.active:focus { background: #6f6dffb5 } .contact-item.unread { background: #ff9d00a1 } .contact-item.unread, .contact-item.unread .contact-item-message { color: #ffffffd4 } .chat-form { border: #8924b100 0px solid } .chat-form-input .form-control, .chat-form-input .hiddendiv { padding: 11px 10px 10px; background-color: ${containerBgRgba}; border-radius: 10px } .badge { display: inline-block; min-width: 20px; padding: 3px 5px 5px; font-size: 12px; font-weight: 500; color: #fff; line-height: 12px; vertical-align: middle; white-space: nowrap; text-align: center; background-color: #0b0b0b55; border-radius: 10px } .payment-card { background: #0009; padding: 20px; border-radius: 10px; margin: 12px 0 } .form-control { border: 0px solid #fff; background-color: #060606; color: #TEXT_COLOR#; border-radius: 10px } .panel-default>.panel-heading { color: #ddd } .review-item-answer { display: inline-block; padding: 15px; background: #0f0f0f; border-radius: 10px; position: relative; color: #fff } .setting-item .btn-gray { background-color: #LINK_COLOR#; color: #fff; border-radius: 8px } .setting-item .btn-gray:hover, .setting-item .btn-gray:focus, .setting-item .btn-gray:active { background-color: #244f81; color: #fff } p { color: #ffffffd9 } .btn-success { border-radius: 8px; border: 0px } .drop-area { background-color: #1e1e1e; border-radius: 8px; color: #d3d3d3; border: 1px solid #0f0f0f } .drop-area.hover { background-color: #323232 } .drop-area.error { background: #ff3434c7; border: #f00; color: #TEXT_COLOR# } .btn-info { border-radius: 8px; background-color: #11a8d5; border: 0px; margin-right: 5px } .btn-warning { border-radius: 8px; background-color: #ffa002; border: 0px } .details, .form-narrow { background-color: #0009; padding: 20px; margin-bottom: 20px; border-radius: 10px } .form-narrow .btn-block, .form-narrow .form-control, .form-narrow .input-group { background-color: #0f0f0f; border-radius: 8px } .nav-tabs>li.active>a, .nav-tabs>li.active>a:hover, .nav-tabs>li.active>a:focus { color: #fff; background-color: #0000 } .lot-fields-multilingual .nav-tabs a { color: #b5b5b5 } table.table-clickable tbody tr a { color: #14e6a4; text-decoration: none } table.table-clickable tbody tr a:hover { color: #fff; text-decoration: underline } .caret { color: #888; } .sort::after { color: #555 !important; } .bootstrap-select > .dropdown-toggle, .bootstrap-select > .dropdown-toggle.bs-placeholder, .bootstrap-select > .dropdown-toggle:hover, .bootstrap-select > .dropdown-toggle:focus, .bootstrap-select > .dropdown-toggle:active, .bootstrap-select.open > .dropdown-toggle { background-color: #060606 !important; background-image: none !important; border: 0px !important; border-radius: 10px; box-shadow: none !important; outline: none !important; color: #TEXT_COLOR# !important } .bootstrap-select .dropdown-toggle .filter-option, .bootstrap-select .dropdown-toggle .filter-option:hover, .bootstrap-select .dropdown-toggle .filter-option:focus { background: transparent; height: 100%; width: 100%; border: 0px; color: inherit } .bootstrap-select .dropdown-toggle .filter-option-inner, .bootstrap-select .dropdown-toggle .filter-option-inner-inner { background: transparent; color: inherit } .has-feedback .form-control { border-radius: 8px } .withdraw-box .slave { background-color: #303030; border-radius: 8px } .withdraw-box .slave:hover { background-color: #3e3e3e; border-radius: 8px } .input-group .form-control:first-child, .input-group-addon:first-child, .input-group-btn:first-child>.btn, .input-group-btn:first-child>.btn-group>.btn, .input-group-btn:first-child>.dropdown-toggle, .input-group-btn:last-child>.btn:not(:last-child):not(.dropdown-toggle), .input-group-btn:last-child>.btn-group:not(:last-child)>.btn { border-radius: 10px 0 0 10px } .bootstrap-select.input-lg .btn, .input-group-lg>.bootstrap-select.form-control .btn, .input-group-lg>.bootstrap-select.input-group-addon .btn, .input-group-lg>.input-group-btn>.bootstrap-select.btn .btn, .bootstrap-select.input-lg .dropdown-menu>li>a, .input-group-lg>.bootstrap-select.form-control .dropdown-menu>li>a, .input-group-lg>.bootstrap-select.input-group-addon .dropdown-menu>li>a, .input-group-lg>.input-group-btn>.bootstrap-select.btn .dropdown-menu>li>a, .input-group-lg>.input-group-btn>.bootstrap-select.btn .dropdown-menu>li>a:hover, .input-group-lg>.input-group-btn>.bootstrap-select.btn .dropdown-menu>li>a:focus { background: transparent; border-radius: 8px } :not(.input-group)>.bootstrap-select.form-control:not([class*=col-]) { background: transparent; border-radius: 8px } .btn-default.dropdown-toggle { color: #fff; border: 0px; background-color: #PRIMARY_COLOR# } .btn-default.dropdown-toggle:hover, .btn-default.dropdown-toggle:focus, .btn-default.dropdown-toggle:active, .btn-default.dropdown-toggle:active:hover, .open>.btn-default.dropdown-toggle, .open>.btn-default.dropdown-toggle:hover, .open>.btn-default.dropdown-toggle:focus, .open>.btn-default.dropdown-toggle:active { color: #fff; border: 0px; background-color: #1a3d6e } .form-control[disabled], .form-control[readonly], fieldset[disabled] .form-control { background-color: #484343 } .payment-title { color: #fff; font-weight: old } .bootstrap-select .dropdown-menu>li>a { color: #b0b0b0 } .bootstrap-select .dropdown-menu>.active>a, .bootstrap-select .dropdown-menu>.active>a:hover, .bootstrap-select .dropdown-menu>.active>a:focus { background-color: #1b1b1b; color: #82dd1e } .chat-header { border: #bd59be00 0px solid } .form-inline .form-control { background-color: #0f0f0f; border-radius: 8px } .chat-contacts, .chat-detail { background: #0009; border: #fff 0px solid } .chat-contacts { border-radius: 10px 0 0 10px } .chat-detail { border-radius: 0 10px 10px 0 } .chat { background: #0009; border-radius: 10px } .contact-item { border-bottom: #fff 0px } .chat-full-header { border-bottom: #fff 0px solid } .chat-full .chat { border-bottom: 0px solid #fff; background-color: #0009; border-radius: 0 } .chat { border-top: 0px solid #fff } .alert-info { background-color: #709fdc3b; border-color: #709fdc; color: #fff !important; border-radius: 8px } .alert-info, .alert-info .chat-msg-text, .alert-info .chat-msg-text * { color: #fff !important; } .alert-info a, .alert-info .chat-msg-text a { color: #LINK_COLOR# !important; } .fa-exclamation-circle:before { filter: brightness(0) invert(1) } .chat-message-list-date .inside { background-color: #0f0f0f; color: #fff; border-radius: 8px } .custom-scroll::-webkit-scrollbar, .chat-message-list::-webkit-scrollbar, .chat-empty::-webkit-scrollbar, .chat-form-input .form-control::-webkit-scrollbar, .chat-form-input .hiddendiv::-webkit-scrollbar { background: #e600ff00; width: 5px; height: 10px } .custom-scroll::-webkit-scrollbar-thumb, .chat-message-list::-webkit-scrollbar-thumb, .chat-empty::-webkit-scrollbar-thumb, .chat-form-input .form-control::-webkit-scrollbar-thumb, .chat-form-input .hiddendiv::-webkit-scrollbar-thumb { background: #1f1f2090 } .chat { border-bottom: 0px solid #90f; background: #0009; border-radius: 10px } .chat-form-input .form-control, .chat-form-input .hiddendiv { transform: translate(-10px) } .form-inline .form-control { background-color: #171718; border-radius: 10px } .theme-select { color: #d3cfc9; background-color: #181a1b; background-image: none; border-color: #383c3f; box-shadow: #00000012 0 1px 1px inset }
    `;

    let themedCss = baseCss
        .replace(/#ff6d15/gi, settings.bgColor1)
        .replace(/#PRIMARY_COLOR#/gi, settings.bgColor1)
        .replace(/#f4cf78/gi, settings.bgColor2)
        .replace(/#ACCENT_COLOR#/gi, settings.bgColor2)
        .replace(/#f0f0f0/gi, settings.textColor)
        .replace(/#TEXT_COLOR#/gi, settings.textColor)
        .replace(/#2d6bb3/gi, settings.linkColor)
        .replace(/#LINK_COLOR#/gi, settings.linkColor);

    themedCss = themedCss.replace(/border-radius: \d+px/g, `border-radius: ${settings.borderRadius}px`);

    if (settings.enableCircleCustomization) {
        let circleCss = `.cd-container .cd, .corner-cd, .profile-cover-img {
            transition: transform 0.3s ease, filter 0.3s ease, opacity 0.3s ease;
            transform: scale(${settings.circleSize / 100});
            filter: blur(${settings.circleBlur}px);
            opacity: ${settings.circleOpacity / 100};
        }`;
        if (!settings.showCircles) {
            circleCss += ` .cd-container { display: none !important; }`;
        }
        themedCss += circleCss;
    }

    if (settings.enableImprovedSeparators) {
        themedCss += `
            /* мягкая линия градиентом, а не размытием: blur на тысячах ячеек перерисовывался при каждом масштабе */
            .tc:not(.tc-selling):not(.tc-finance) .tc-item > div {
                border-top: none !important;
                background-image: linear-gradient(to bottom, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.05) 1px, rgba(255, 255, 255, 0) 3px) !important;
                background-repeat: no-repeat !important;
            }
        `;
    }

    if (settings.enableGlassmorphism) {
        const glassBg = hexToRgba(settings.containerBgColor, settings.containerBgOpacity);
        themedCss += `
            .offer, .tc, .modal-content, .chat-contacts, .chat-detail, .chat, .dropdown-menu, .panel, .content-with-cd-wide, .payment-card, .details, .form-narrow {
                background: ${glassBg} !important;
                backdrop-filter: blur(${settings.glassmorphismBlur}px);
                -webkit-backdrop-filter: blur(${settings.glassmorphismBlur}px);
                border: 1px solid rgba(255, 255, 255, 0.1) !important;
            }
        `;
    }

    if (settings.enableCustomScrollbar) {
        themedCss += `
            ::-webkit-scrollbar {
                width: ${settings.scrollbarWidth}px;
            }
            ::-webkit-scrollbar-track {
                background: ${settings.scrollbarTrackColor};
            }
            ::-webkit-scrollbar-thumb {
                background: ${settings.scrollbarThumbColor};
                border-radius: ${settings.scrollbarWidth}px;
            }
            ::-webkit-scrollbar-thumb:hover {
                background: ${settings.scrollbarThumbColor}CC; 
            }
        `;
    }

    return themedCss;
}

// Фон темы хранится в chrome.storage.local как data URL. Фото с телефона весит 5-10 МБ и
// одно занимало почти всё хранилище расширения (лимит 10 МБ), после чего переставали
// сохраняться остальные настройки. Статичные картинки ужимаем до 2560 px в WebP,
// анимированные (GIF, WebP) не трогаем, чтобы не потерять анимацию.
const FPT_BG_SHRINK_FROM = 1500000;
function fptBgIsAnimatedOrSmall(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return true;
    if (dataUrl.length < FPT_BG_SHRINK_FROM) return true;
    return /^data:image\/(gif|webp|svg)/i.test(dataUrl);
}
async function fptShrinkBgImage(dataUrl) {
    if (fptBgIsAnimatedOrSmall(dataUrl)) return dataUrl;
    try {
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
        const k = Math.min(1, 2560 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const out = c.toDataURL('image/webp', 0.86);
        return (out.startsWith('data:image/webp') && out.length < dataUrl.length) ? out : dataUrl;
    } catch (_) {
        return dataUrl;
    }
}
let _fptBgShrinkTried = false;
async function fptShrinkStoredBgOnce(theme) {
    if (_fptBgShrinkTried || !theme || fptBgIsAnimatedOrSmall(theme.bgImage)) return;
    _fptBgShrinkTried = true;
    const smaller = await fptShrinkBgImage(theme.bgImage);
    if (smaller === theme.bgImage) return;
    const { fpToolsTheme: cur = {} } = await chrome.storage.local.get('fpToolsTheme');
    if (cur.bgImage !== theme.bgImage) return;
    await chrome.storage.local.set({ fpToolsTheme: { ...cur, bgImage: smaller } });
    console.log(`FP Tools: фон темы ужат ${Math.round(theme.bgImage.length / 1024)} ➥ ${Math.round(smaller.length / 1024)} КБ`);
}

async function applyCustomTheme() {
    const { enableCustomTheme = false, fpToolsTheme = {} } = await chrome.storage.local.get(['enableCustomTheme', 'fpToolsTheme']);
    fptShrinkStoredBgOnce(fpToolsTheme).catch(() => {});
    let styleEl = document.getElementById('fp-tools-custom-theme');
    let overrideStyleEl = document.getElementById(THEME_OVERRIDE_STYLE_ID);
    const flashFixStyle = document.getElementById('fp-tools-flash-fix');

    // Контур тексту работает независимо от кастомной темы.
    applyFptTextOutline({ ...DEFAULT_THEME, ...fpToolsTheme });

    if (!enableCustomTheme) {
        document.documentElement.classList.remove('fpt-custom-theme-on');
        document.documentElement.classList.add('fpt-custom-theme-off');
        if (styleEl) styleEl.remove();
        manageFontImports({font: 'Helvetica Neue'});
        if (!overrideStyleEl) {
            overrideStyleEl = document.createElement('style');
            overrideStyleEl.id = THEME_OVERRIDE_STYLE_ID;
            document.head.appendChild(overrideStyleEl);
        }
        overrideStyleEl.textContent = `
            .fp-stats-header h1, .stat-card-value, .detail-value { color: #111 !important; }
            .stat-card-label, .detail-label { color: #555 !important; }
        `;
        if (flashFixStyle) flashFixStyle.remove();
        // Палитра --fpt-* зависит от фактического фона страницы. После выключения
        // темы фон становится светлым НЕ мгновенно, поэтому пересчитываем переменные
        // на следующих кадрах - иначе панели (статистика и пр.) останутся тёмными
        // на белой странице («чёрное окно статистики»).
        if (typeof fptApplyThemeVars === 'function') {
            requestAnimationFrame(() => { try { fptApplyThemeVars(); } catch (_) {} });
            setTimeout(() => { try { fptApplyThemeVars(); } catch (_) {} }, 120);
            setTimeout(() => { try { fptApplyThemeVars(); } catch (_) {} }, 400);
        }
        return;
    }
    
    if (overrideStyleEl) {
        overrideStyleEl.remove();
    }
    document.documentElement.classList.add('fpt-custom-theme-on');
    document.documentElement.classList.remove('fpt-custom-theme-off');

    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'fp-tools-custom-theme';
        document.head.appendChild(styleEl);
    }

    const settings = { ...DEFAULT_THEME, ...fpToolsTheme };

    manageFontImports(settings);
    let themeCss = getCustomThemeCss(settings);
    themeCss += ` body { visibility: visible !important; } `; 
    // тот же текст заново не ставим: иначе браузер пересчитывает стили всей страницы
    if (styleEl.textContent !== themeCss) styleEl.textContent = themeCss;
    // фон становится тёмным не мгновенно - пересчитываем палитру на след. кадрах
    if (typeof fptApplyThemeVars === 'function') {
        requestAnimationFrame(() => { try { fptApplyThemeVars(); } catch (_) {} });
        setTimeout(() => { try { fptApplyThemeVars(); } catch (_) {} }, 120);
        setTimeout(() => { try { fptApplyThemeVars(); } catch (_) {} }, 400);
    }
}

function updateCirclePreview() {
    const previewContainer = document.getElementById('circlePreviewContainer');
    const previewEl = document.getElementById('circlePreview');
    if (!previewEl || !previewContainer) return;

    const show = document.getElementById('showCircles').checked;
    const size = document.getElementById('circleSize').value;
    const opacity = document.getElementById('circleOpacity').value;
    const blur = document.getElementById('circleBlur').value;

    previewContainer.style.opacity = show ? '1' : '0.3';
    previewEl.style.transform = `scale(${size / 100})`;
    previewEl.style.opacity = opacity / 100;
    previewEl.style.filter = `blur(${blur}px)`;
}

async function updateThemePreview() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    const settings = { ...DEFAULT_THEME, ...fpToolsTheme };

    const elements = {
        previewDiv: document.getElementById('bg-image-preview'),
        color1Input: document.getElementById('themeColor1'),
        color2Input: document.getElementById('themeColor2'),
        containerBgColorInput: document.getElementById('themeContainerBgColor'),
        textColorInput: document.getElementById('themeTextColor'),
        linkColorInput: document.getElementById('themeLinkColor'),
        fontSelect: document.getElementById('themeFontSelect'),
        bgBlurSlider: document.getElementById('themeBgBlur'),
        bgBlurValue: document.getElementById('themeBgBlurValue'),
        bgBrightnessSlider: document.getElementById('themeBgBrightness'),
        bgBrightnessValue: document.getElementById('themeBgBrightnessValue'),
        containerBgOpacitySlider: document.getElementById('themeContainerBgOpacity'),
        containerBgOpacityValue: document.getElementById('themeContainerBgOpacityValue'),
        borderRadiusSlider: document.getElementById('themeBorderRadius'),
        borderRadiusValue: document.getElementById('themeBorderRadiusValue'),
        enableCircleCustomization: document.getElementById('enableCircleCustomization'),
        circleCustomizationControls: document.getElementById('circleCustomizationControls'),
        showCircles: document.getElementById('showCircles'),
        circleSize: document.getElementById('circleSize'),
        circleSizeValue: document.getElementById('circleSizeValue'),
        circleOpacity: document.getElementById('circleOpacity'),
        circleOpacityValue: document.getElementById('circleOpacityValue'),
        circleBlur: document.getElementById('circleBlur'),
        circleBlurValue: document.getElementById('circleBlurValue'),
        enableImprovedSeparators: document.getElementById('enableImprovedSeparators'),
        headerPositionSelect: document.getElementById('headerPositionSelect'),
        enableGlassmorphism: document.getElementById('enableGlassmorphism'),
        glassmorphismControls: document.getElementById('glassmorphismControls'),
        glassmorphismBlur: document.getElementById('glassmorphismBlur'),
        glassmorphismBlurValue: document.getElementById('glassmorphismBlurValue'),
        enableCustomScrollbar: document.getElementById('enableCustomScrollbar'),
        customScrollbarControls: document.getElementById('customScrollbarControls'),
        scrollbarThumbColor: document.getElementById('scrollbarThumbColor'),
        scrollbarTrackColor: document.getElementById('scrollbarTrackColor'),
        scrollbarWidth: document.getElementById('scrollbarWidth'),
        scrollbarWidthValue: document.getElementById('scrollbarWidthValue'),
        generatePaletteBtn: document.getElementById('generatePaletteBtn'),
    };

    if(elements.previewDiv) {
        if (settings.bgImage) {
            elements.previewDiv.style.backgroundImage = `url(${settings.bgImage})`;
            elements.previewDiv.textContent = '';
            if (elements.generatePaletteBtn) elements.generatePaletteBtn.disabled = false;
        } else {
            elements.previewDiv.style.backgroundImage = 'none';
            elements.previewDiv.textContent = 'Нет изображения';
            if (elements.generatePaletteBtn) elements.generatePaletteBtn.disabled = true;
        }
    }
    if(elements.color1Input) elements.color1Input.value = settings.bgColor1;
    if(elements.color2Input) elements.color2Input.value = settings.bgColor2;
    if(elements.containerBgColorInput) elements.containerBgColorInput.value = settings.containerBgColor;
    if(elements.textColorInput) elements.textColorInput.value = settings.textColor;
    if(elements.linkColorInput) elements.linkColorInput.value = settings.linkColor;
    if(elements.fontSelect) elements.fontSelect.value = settings.font;
    if(elements.bgBlurSlider) elements.bgBlurSlider.value = settings.bgBlur;
    if(elements.bgBlurValue) elements.bgBlurValue.textContent = `${settings.bgBlur}px`;
    if(elements.bgBrightnessSlider) elements.bgBrightnessSlider.value = settings.bgBrightness;
    if(elements.bgBrightnessValue) elements.bgBrightnessValue.textContent = `${settings.bgBrightness}%`;
    if(elements.containerBgOpacitySlider) elements.containerBgOpacitySlider.value = settings.containerBgOpacity * 100;
    if(elements.containerBgOpacityValue) elements.containerBgOpacityValue.textContent = `${Math.round(settings.containerBgOpacity * 100)}%`;
    if(elements.borderRadiusSlider) elements.borderRadiusSlider.value = settings.borderRadius;
    if(elements.borderRadiusValue) elements.borderRadiusValue.textContent = `${settings.borderRadius}px`;

    if (elements.enableCircleCustomization) elements.enableCircleCustomization.checked = settings.enableCircleCustomization;
    if (elements.circleCustomizationControls) elements.circleCustomizationControls.style.display = settings.enableCircleCustomization ? 'block' : 'none';
    if (elements.showCircles) elements.showCircles.checked = settings.showCircles;
    if (elements.circleSize) elements.circleSize.value = settings.circleSize;
    if (elements.circleSizeValue) elements.circleSizeValue.textContent = `${settings.circleSize}%`;
    if (elements.circleOpacity) elements.circleOpacity.value = settings.circleOpacity;
    if (elements.circleOpacityValue) elements.circleOpacityValue.textContent = `${settings.circleOpacity}%`;
    if (elements.circleBlur) elements.circleBlur.value = settings.circleBlur;
    if (elements.circleBlurValue) elements.circleBlurValue.textContent = `${settings.circleBlur}px`;
    if (elements.enableImprovedSeparators) elements.enableImprovedSeparators.checked = settings.enableImprovedSeparators;
    if(elements.headerPositionSelect) elements.headerPositionSelect.value = settings.headerPosition || 'top';

    if (elements.enableGlassmorphism) elements.enableGlassmorphism.checked = settings.enableGlassmorphism;
    if (elements.glassmorphismControls) elements.glassmorphismControls.style.display = settings.enableGlassmorphism ? 'block' : 'none';
    if (elements.glassmorphismBlur) elements.glassmorphismBlur.value = settings.glassmorphismBlur;
    if (elements.glassmorphismBlurValue) elements.glassmorphismBlurValue.textContent = `${settings.glassmorphismBlur}px`;

    if (elements.enableCustomScrollbar) elements.enableCustomScrollbar.checked = settings.enableCustomScrollbar;
    if (elements.customScrollbarControls) elements.customScrollbarControls.style.display = settings.enableCustomScrollbar ? 'block' : 'none';
    if (elements.scrollbarThumbColor) elements.scrollbarThumbColor.value = settings.scrollbarThumbColor;
    if (elements.scrollbarTrackColor) elements.scrollbarTrackColor.value = settings.scrollbarTrackColor;
    if (elements.scrollbarWidth) elements.scrollbarWidth.value = settings.scrollbarWidth;
    if (elements.scrollbarWidthValue) elements.scrollbarWidthValue.textContent = `${settings.scrollbarWidth}px`;

    updateCirclePreview();
}

function toggleThemeControls(disabled) {
    const controls = [
        'uploadBgImageBtn', 'removeBgImageBtn', 'bgImageInput',
        'themeColor1', 'themeColor2', 'themeContainerBgColor', 'themeTextColor', 'themeLinkColor',
        'themeFontSelect', 'themeBgBlur', 'themeBgBrightness', 'themeContainerBgOpacity', 'themeBorderRadius',
        'resetThemeBtn',
        'enableCircleCustomization', 'showCircles', 'circleSize', 'circleOpacity', 'circleBlur',
        'enableImprovedSeparators', 'headerPositionSelect',
        'enableGlassmorphism', 'glassmorphismBlur',
        'enableCustomScrollbar', 'scrollbarThumbColor', 'scrollbarTrackColor', 'scrollbarWidth',
        'generatePaletteBtn', 'randomizeThemeBtn', 'exportThemeBtn', 'importThemeBtn'
    ];
    controls.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = disabled;
    });

    const circleControlsContainer = document.getElementById('circleCustomizationControls');
    if (circleControlsContainer) {
        if (disabled) {
            circleControlsContainer.style.display = 'none';
        } else {
            const enableCirclesCheckbox = document.getElementById('enableCircleCustomization');
            circleControlsContainer.style.display = enableCirclesCheckbox.checked ? 'block' : 'none';
        }
    }
    const glassControls = document.getElementById('glassmorphismControls');
    if (glassControls) glassControls.style.display = (!disabled && document.getElementById('enableGlassmorphism').checked) ? 'block' : 'none';
    
    const scrollbarControls = document.getElementById('customScrollbarControls');
    if (scrollbarControls) scrollbarControls.style.display = (!disabled && document.getElementById('enableCustomScrollbar').checked) ? 'block' : 'none';
}

async function randomizeTheme() {
    const { fpToolsTheme: currentTheme = {} } = await chrome.storage.local.get(['fpToolsTheme']);
    const randomHex = () => '#' + Math.floor(Math.random()*16777215).toString(16).padStart(6, '0');
    const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

    const fontsWithDefault = ['Helvetica Neue', ...GOOGLE_FONTS];

    const randomTheme = {
        bgColor1: randomHex(),
        bgColor2: randomHex(),
        containerBgColor: randomHex(),
        containerBgOpacity: Math.random() * 0.8 + 0.2, 
        textColor: randomHex(),
        linkColor: randomHex(),
        font: fontsWithDefault[randomInt(0, fontsWithDefault.length - 1)],
        bgBlur: randomInt(0, 15),
        bgBrightness: randomInt(50, 120),
        borderRadius: randomInt(0, 25),
        enableCircleCustomization: Math.random() > 0.5,
        showCircles: Math.random() > 0.3,
        circleSize: randomInt(70, 130),
        circleOpacity: randomInt(20, 100),
        circleBlur: randomInt(0, 30),
        enableImprovedSeparators: Math.random() > 0.5,
        headerPosition: Math.random() > 0.5 ? 'top' : 'bottom',
        enableGlassmorphism: Math.random() > 0.5,
        glassmorphismBlur: randomInt(5, 20),
        enableCustomScrollbar: Math.random() > 0.5,
        scrollbarThumbColor: randomHex(),
        scrollbarTrackColor: randomHex(),
        scrollbarWidth: randomInt(4, 12)
    };

    if (currentTheme.bgImage) {
        randomTheme.bgImage = currentTheme.bgImage;
    }

    try {
        await chrome.storage.local.set({ fpToolsTheme: randomTheme });
        await applyCustomTheme();
        await applyHeaderPosition();
        await updateThemePreview();
        showNotification('Тема рандомизирована! ✨');
    } catch (error) {
        console.error('FP Tools: Error randomizing theme:', error);
        showNotification('Ошибка при рандомизации темы.', true);
    }
}

async function exportTheme() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    const settingsToExport = { ...DEFAULT_THEME, ...fpToolsTheme };

    const themeName = prompt("Введите название темы:", "Моя тема");
    if (!themeName || themeName.trim() === "") {
        return;
    }

    const fileName = `${themeName.trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '_')}.fptheme`;
    const fileContent = JSON.stringify(settingsToExport, null, 2);
    const blob = new Blob([fileContent], { type: 'application/json' });

    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);

    showNotification(`Тема "${themeName}" экспортирована!`);
}

function importTheme(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const importedTheme = JSON.parse(e.target.result);
            if (importedTheme && importedTheme.bgColor1 && importedTheme.font) {
                await chrome.storage.local.set({ fpToolsTheme: importedTheme });
                await applyCustomTheme();
                await applyHeaderPosition();
                await updateThemePreview();
                showNotification('Тема успешно импортирована!');
            } else {
                throw new Error("Неверный формат файла темы.");
            }
        } catch (err) {
            showNotification(`Ошибка импорта: ${err.message}`, true);
        }
    };
    reader.readAsText(file);
    event.target.value = ''; 
}

async function generatePaletteFromImage() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    if (!fpToolsTheme.bgImage) {
        showNotification('Сначала загрузите фоновое изображение.', true);
        return;
    }

    const btn = document.getElementById('generatePaletteBtn');
    if (!btn) return;
    
    const btnTextSpan = btn.querySelector('span:not(.material-icons)');
    const originalText = btnTextSpan ? btnTextSpan.textContent : 'Создать палитру';
    
    btn.disabled = true;
    if (btnTextSpan) btnTextSpan.textContent = 'Анализ...';

    try {
        const img = new Image();
        img.crossOrigin = "Anonymous"; 
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        
        const promise = new Promise((resolve, reject) => {
            img.onload = async () => {
                const size = 100;
                canvas.width = size;
                canvas.height = size;
                ctx.drawImage(img, 0, 0, size, size);
                
                const imageData = ctx.getImageData(0, 0, size, size).data;
                const colorMap = {};
                for (let i = 0; i < imageData.length; i += 4) {
                    if (imageData[i+3] < 128) continue; 
                    const r = Math.round(imageData[i] / 32) * 32;
                    const g = Math.round(imageData[i+1] / 32) * 32;
                    const b = Math.round(imageData[i+2] / 32) * 32;
                    const key = `${r},${g},${b}`;
                    colorMap[key] = (colorMap[key] || 0) + 1;
                }

                const sortedColors = Object.entries(colorMap).sort((a, b) => b[1] - a[1]);
                
                const toHex = (rgbStr) => {
                    const [r, g, b] = rgbStr.split(',').map(Number);
                    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).padStart(6, '0')}`;
                };
                
                const getContrastColor = (hex) => {
                    const [r,g,b] = hex.match(/\w\w/g).map(x => parseInt(x,16));
                    return (r*0.299 + g*0.587 + b*0.114) > 128 ? '#111111' : '#FFFFFF';
                };

                const newPalette = {};
                if (sortedColors.length > 0) newPalette.containerBgColor = toHex(sortedColors[0][0]);
                if (sortedColors.length > 1) newPalette.bgColor1 = toHex(sortedColors[1][0]);
                if (sortedColors.length > 2) newPalette.bgColor2 = toHex(sortedColors[2][0]);
                if (sortedColors.length > 3) newPalette.linkColor = toHex(sortedColors[3][0]);
                
                if (newPalette.containerBgColor) newPalette.textColor = getContrastColor(newPalette.containerBgColor);
                
                const finalTheme = { ...fpToolsTheme, ...newPalette };

                await chrome.storage.local.set({ fpToolsTheme: finalTheme });
                await applyCustomTheme();
                await updateThemePreview();
                showNotification('Палитра успешно сгенерирована!');
                resolve();
            };
            img.onerror = () => { reject(new Error('Не удалось загрузить изображение для анализа.')); };
        });
        
        img.src = fpToolsTheme.bgImage;
        await promise;

    } catch (error) {
        showNotification(`Ошибка: ${error.message}`, true);
    } finally {
        btn.disabled = false;
        if (btnTextSpan) btnTextSpan.textContent = originalText;
    }
}

function createShareThemeModal() {
    if (document.getElementById('fp-tools-share-theme-modal')) return;

    const modalOverlay = createElement('div', { id: 'fp-tools-share-theme-modal', class: 'fp-tools-share-modal-overlay' });
    modalOverlay.innerHTML = `
        <div class="fp-tools-share-modal-content">
            <div class="fp-tools-share-modal-header">
                <h3>Поделиться темой</h3>
                <button class="fp-tools-share-modal-close">&times;</button>
            </div>
            <div class="fp-tools-share-modal-body">
                <p>Для того, чтобы поделиться темой, вы можете нажать кнопку "ЭКСПОРТ" и поделиться темой с телеграм-ботом <a href="https://t.me/FunPayThemesBot" target="_blank">@FunPayThemesBot</a>.</p>
                <p>Там вы сможете кинуть файл темы и поделиться темой по ссылке либо выложить в боте в публичный доступ чтобы другие люди тоже могли скачивать.</p>
            </div>
            <div class="fp-tools-share-modal-footer">
                <a href="https://t.me/FunPayThemesBot" target="_blank" class="btn">Перейти к боту</a>
            </div>
        </div>
    `;
    document.body.appendChild(modalOverlay);

    const closeModal = () => modalOverlay.style.display = 'none';
    modalOverlay.addEventListener('click', (e) => {
        if (e.target === modalOverlay) closeModal();
    });
    modalOverlay.querySelector('.fp-tools-share-modal-close').addEventListener('click', closeModal);
}

function setupThemeCustomizationHandlers() {
    const fontSelect = document.getElementById('themeFontSelect');
    if(fontSelect && fontSelect.options.length === 0) {
        const allFonts = ['Системный (Helvetica Neue)', ...GOOGLE_FONTS];
        allFonts.forEach(font => {
            const option = document.createElement('option');
            option.value = font === 'Системный (Helvetica Neue)' ? 'Helvetica Neue' : font;
            option.textContent = font;
            fontSelect.appendChild(option);
        });
    }

    const liveUpdate = async (event) => {
        const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
        const newSettings = { ...DEFAULT_THEME, ...fpToolsTheme };
        const el = event.target;

        switch(el.id) {
            case 'themeColor1': newSettings.bgColor1 = el.value; break;
            case 'themeColor2': newSettings.bgColor2 = el.value; break;
            case 'themeContainerBgColor': newSettings.containerBgColor = el.value; break;
            case 'themeTextColor': newSettings.textColor = el.value; break;
            case 'themeLinkColor': newSettings.linkColor = el.value; break;
            case 'themeBgBlur': newSettings.bgBlur = el.value; break;
            case 'themeBgBrightness': newSettings.bgBrightness = el.value; break;
            case 'themeContainerBgOpacity': newSettings.containerBgOpacity = el.value / 100; break;
            case 'themeBorderRadius': newSettings.borderRadius = el.value; break;
            case 'circleSize': newSettings.circleSize = el.value; break;
            case 'circleOpacity': newSettings.circleOpacity = el.value; break;
            case 'circleBlur': newSettings.circleBlur = el.value; break;
            case 'glassmorphismBlur': newSettings.glassmorphismBlur = el.value; break;
            case 'scrollbarThumbColor': newSettings.scrollbarThumbColor = el.value; break;
            case 'scrollbarTrackColor': newSettings.scrollbarTrackColor = el.value; break;
            case 'scrollbarWidth': newSettings.scrollbarWidth = el.value; break;
        }

        await chrome.storage.local.set({ fpToolsTheme: newSettings });
        applyCustomTheme();
    };

    const throttledLiveUpdate = throttle(liveUpdate, 100);

    const liveControls = [
        'themeColor1', 'themeColor2', 'themeContainerBgColor', 'themeTextColor', 'themeLinkColor',
        'themeBgBlur', 'themeBgBrightness', 'themeContainerBgOpacity', 'themeBorderRadius',
        'circleSize', 'circleOpacity', 'circleBlur', 'glassmorphismBlur',
        'scrollbarThumbColor', 'scrollbarTrackColor', 'scrollbarWidth'
    ];
    liveControls.forEach(id => {
        document.getElementById(id)?.addEventListener('input', throttledLiveUpdate);
    });

    const changeControls = [
        'themeFontSelect', 'enableCustomThemeCheckbox', 'bgImageInput',
        'enableCircleCustomization', 'showCircles', 'enableImprovedSeparators',
        'headerPositionSelect', 'enableGlassmorphism', 'enableCustomScrollbar'
    ];
    changeControls.forEach(id => {
        document.getElementById(id)?.addEventListener('change', async (event) => {
            const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
            const newSettings = { ...DEFAULT_THEME, ...fpToolsTheme };
            let applyAll = true;

            if (id === 'enableCustomThemeCheckbox') {
                await chrome.storage.local.set({ enableCustomTheme: event.target.checked });
                toggleThemeControls(!event.target.checked);
            } else if (id === 'bgImageInput') {
                 const file = event.target.files[0];
                 if (!file) return;
                 (async () => {
                     const raw = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
                     newSettings.bgImage = await fptShrinkBgImage(raw);
                     await chrome.storage.local.set({ fpToolsTheme: newSettings });
                     applyCustomTheme();
                     updateThemePreview();
                 })().catch(e => console.warn('FP Tools: не удалось сохранить фон:', e && e.message));
                 applyAll = false;
            } else {
                if (id === 'enableCircleCustomization') {
                    document.getElementById('circleCustomizationControls').style.display = event.target.checked ? 'block' : 'none';
                    newSettings.enableCircleCustomization = event.target.checked;
                } else if (id === 'showCircles') {
                    newSettings.showCircles = event.target.checked;
                } else if (id === 'enableImprovedSeparators') {
                    newSettings.enableImprovedSeparators = event.target.checked;
                } else if (id === 'themeFontSelect') {
                     newSettings.font = event.target.value;
                } else if (id === 'headerPositionSelect') {
                     newSettings.headerPosition = event.target.value;
                } else if (id === 'enableGlassmorphism') {
                     document.getElementById('glassmorphismControls').style.display = event.target.checked ? 'block' : 'none';
                     newSettings.enableGlassmorphism = event.target.checked;
                } else if (id === 'enableCustomScrollbar') {
                     document.getElementById('customScrollbarControls').style.display = event.target.checked ? 'block' : 'none';
                     newSettings.enableCustomScrollbar = event.target.checked;
                }
                await chrome.storage.local.set({ fpToolsTheme: newSettings });
            }

            if(applyAll) {
                applyCustomTheme();
                applyHeaderPosition();
                updateCirclePreview();
            }
        });
    });

    ['themeBgBlur', 'themeBgBrightness', 'themeContainerBgOpacity', 'themeBorderRadius', 'circleSize', 'circleOpacity', 'circleBlur', 'glassmorphismBlur', 'scrollbarWidth'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', (e) => {
             const valueLabel = document.getElementById(`${id}Value`);
             if (!valueLabel) return;
             if (id === 'themeBgBlur' || id === 'themeBorderRadius' || id === 'circleBlur' || id === 'glassmorphismBlur' || id === 'scrollbarWidth') valueLabel.textContent = `${e.target.value}px`;
             else if (id === 'themeBgBrightness' || id === 'themeContainerBgOpacity' || id === 'circleSize' || id === 'circleOpacity') valueLabel.textContent = `${e.target.value}%`;
             updateCirclePreview();
        });
    });

    document.getElementById('uploadBgImageBtn')?.addEventListener('click', () => document.getElementById('bgImageInput').click());

    document.getElementById('removeBgImageBtn')?.addEventListener('click', async () => {
         const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
         if (!fpToolsTheme.bgImage) return; 
         delete fpToolsTheme.bgImage;
         await chrome.storage.local.set({ fpToolsTheme: fpToolsTheme });
         applyCustomTheme();
         updateThemePreview();
         showNotification('Фоновое изображение удалено.');
    });

    document.getElementById('resetThemeBtn')?.addEventListener('click', async () => {
        if (!confirm('Вы уверены, что хотите сбросить все настройки темы и оформления?')) return;
        await chrome.storage.local.remove('fpToolsTheme');
        applyCustomTheme();
        applyHeaderPosition();
        updateThemePreview();
        showNotification('Настройки темы сброшены. Страница будет перезагружена для применения.');
        setTimeout(() => window.location.reload(), 1500);
    });

    createShareThemeModal();
    document.getElementById('shareThemeBtn')?.addEventListener('click', () => {
        const modal = document.getElementById('fp-tools-share-theme-modal');
        if (modal) modal.style.display = 'flex';
    });
    document.getElementById('randomizeThemeBtn')?.addEventListener('click', randomizeTheme);
    document.getElementById('exportThemeBtn')?.addEventListener('click', exportTheme);
    document.getElementById('importThemeBtn')?.addEventListener('click', () => {
        document.getElementById('importThemeInput').click();
    });
    document.getElementById('importThemeInput')?.addEventListener('change', importTheme);
    document.getElementById('generatePaletteBtn')?.addEventListener('click', generatePaletteFromImage);

    setupFptMenuTransparency();
}

// ════════════════════════════════════════════════════════════════════════════
// Прозрачное меню FunPay Tools
// ════════════════════════════════════════════════════════════════════════════

// Применяет настройки прозрачности к окну .fp-tools-popup.
// Может принять явные значения (из контролов) - иначе читает из storage.
//
// FP Tools: по просьбе пользователя меню больше НЕ делается прозрачным поверх
// темы (это давало нечитаемый результат и артефакты). Теперь меню всегда
// сплошное и красится авто-темой (fptm-themed): светлая тема сайта → белое меню,
// тёмная → тёмно-серое. Поэтому здесь мы принудительно снимаем режим прозрачности.
async function applyFptMenuTransparency(override) {
    const popup = document.querySelector('.fp-tools-popup');
    if (!popup) return;

    let s;
    if (override) {
        s = override;
    } else {
        const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
        s = { ...DEFAULT_THEME, ...fpToolsTheme };
    }

    // Прозрачный режим отключён полностью — всегда сплошное авто-тема-меню.
    s = { ...s, menuTransparent: false };

    if (s.menuTransparent) {
        const alpha = Math.max(0, Math.min(100, parseFloat(s.menuOpacity))) / 100;
        const tintC = s.menuTintColor || DEFAULT_THEME.menuTintColor;
        popup.style.setProperty('--fpt-menu-bg', hexToRgba(tintC, alpha));
        // кнопки боковой панели - на 2% плотнее самого меню (как просил пользователь)
        popup.style.setProperty('--fpt-menu-navbtn', hexToRgba(tintC, Math.min(1, alpha + 0.02)));
        // активный пункт - заметнее, на 8% плотнее
        popup.style.setProperty('--fpt-menu-navactive', hexToRgba(tintC, Math.min(1, alpha + 0.08)));
        popup.classList.add('fpt-menu-transparent');

        // ЧИТАЕМОСТЬ: при 3% прозрачности на СВЕТЛОМ фоне (белая/выключенная тема)
        // светлый текст меню сливается. Определяем яркость фона за меню и:
        //   - на светлом фоне → тёмный текст меню + светлый скрим;
        //   - на тёмном фоне → светлый текст + тёмный скрим.
        // Скрим (var --fpt-menu-scrim) - тонкая контрастная подложка поверх блюра,
        // чтобы текст читался при любой теме, не делая меню непрозрачным.
        let lightBg = false;
        try {
            if (typeof fptResolveBg === 'function' && typeof fptLuma === 'function') {
                lightBg = fptLuma(fptResolveBg()) >= 0.5;
            }
        } catch (_) {}
        popup.classList.toggle('fpt-menu-on-light', lightBg);
        popup.classList.toggle('fpt-menu-on-dark', !lightBg);
        // скрим: на светлом - белесый, на тёмном - чёрный; даёт контраст тексту
        popup.style.setProperty('--fpt-menu-scrim', lightBg ? 'rgba(245,245,250,0.80)' : 'rgba(15,16,22,0.45)');

        if (s.menuBlurEnabled) {
            popup.style.setProperty('--fpt-menu-blur', `${parseInt(s.menuBlur, 10) || 0}px`);
            popup.classList.add('fpt-menu-blur');
        } else {
            popup.classList.remove('fpt-menu-blur');
        }
    } else {
        popup.classList.remove('fpt-menu-transparent', 'fpt-menu-blur', 'fpt-menu-on-light', 'fpt-menu-on-dark');
        popup.style.removeProperty('--fpt-menu-bg');
        popup.style.removeProperty('--fpt-menu-navbtn');
        popup.style.removeProperty('--fpt-menu-navactive');
        popup.style.removeProperty('--fpt-menu-scrim');
        popup.style.removeProperty('--fpt-menu-blur');
    }
}

// Загружает значения в контролы и навешивает обработчики.
// Из UI настраивается только ЦВЕТ; прозрачность и размытие фиксированы (дефолты).
async function setupFptMenuTransparency() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    const s = { ...DEFAULT_THEME, ...fpToolsTheme };

    const enabled    = document.getElementById('fptMenuTransparentEnabled');
    const controls   = document.getElementById('fptMenuTransparentControls');
    const tint       = document.getElementById('fptMenuTintColor');
    if (!enabled) return;

    enabled.checked = !!s.menuTransparent;
    if (controls) controls.style.display = s.menuTransparent ? 'block' : 'none';
    if (tint) tint.value = s.menuTintColor || DEFAULT_THEME.menuTintColor;
    // «Контур тексту» имеет смысл только при прозрачном меню - иначе скрываем весь блок.
    const outlineGroup0 = document.getElementById('fptTextOutlineGroup');
    if (outlineGroup0) outlineGroup0.style.display = s.menuTransparent ? '' : 'none';

    applyFptMenuTransparency(s);

    const save = async (patch) => {
        const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
        const next = { ...DEFAULT_THEME, ...fpToolsTheme, ...patch };
        await chrome.storage.local.set({ fpToolsTheme: next });
    };

    enabled.addEventListener('change', (e) => {
        if (controls) controls.style.display = e.target.checked ? 'block' : 'none';
        const outlineGroup = document.getElementById('fptTextOutlineGroup');
        if (outlineGroup) outlineGroup.style.display = e.target.checked ? '' : 'none';
        applyFptMenuTransparency({ ...DEFAULT_THEME, ...s,
            menuTransparent: e.target.checked,
            menuTintColor: (tint && tint.value) || DEFAULT_THEME.menuTintColor });
        save({ menuTransparent: e.target.checked });
        // контур зависит от прозрачного меню - пересчитываем с актуальным состоянием
        const oEnabled = document.getElementById('fptTextOutlineEnabled');
        const oColor = document.getElementById('fptTextOutlineColor');
        const oWidth = document.getElementById('fptTextOutlineWidth');
        applyFptTextOutline({ ...DEFAULT_THEME, ...s,
            menuTransparent: e.target.checked,
            textOutlineEnabled: !!(oEnabled && oEnabled.checked),
            textOutlineColor: (oColor && oColor.value) || '#000000',
            textOutlineWidth: oWidth ? parseFloat(oWidth.value) : 1 });
    });
    tint?.addEventListener('input', () => {
        applyFptMenuTransparency({ ...DEFAULT_THEME, ...s,
            menuTransparent: enabled.checked, menuTintColor: tint.value });
    });
    tint?.addEventListener('change', () => save({ menuTintColor: tint.value }));

    setupFptTextOutline();
}

// Пере-синхронизирует контролы из storage (вызывается при КАЖДОМ открытии меню),
// чтобы галочки/цвета всегда отражали сохранённое состояние, даже если что-то
// перетёрло DOM ранее.
async function syncFptMenuControls() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    const s = { ...DEFAULT_THEME, ...fpToolsTheme };

    const enabled  = document.getElementById('fptMenuTransparentEnabled');
    const controls = document.getElementById('fptMenuTransparentControls');
    const tint     = document.getElementById('fptMenuTintColor');
    if (enabled) enabled.checked = !!s.menuTransparent;
    if (controls) controls.style.display = s.menuTransparent ? 'block' : 'none';
    if (tint) tint.value = s.menuTintColor || DEFAULT_THEME.menuTintColor;
    const outlineGroupSync = document.getElementById('fptTextOutlineGroup');
    if (outlineGroupSync) outlineGroupSync.style.display = s.menuTransparent ? '' : 'none';

    const oEn  = document.getElementById('fptTextOutlineEnabled');
    const oCtl = document.getElementById('fptTextOutlineControls');
    const oCol = document.getElementById('fptTextOutlineColor');
    const oW   = document.getElementById('fptTextOutlineWidth');
    const oWV  = document.getElementById('fptTextOutlineWidthValue');
    if (oEn) oEn.checked = !!s.textOutlineEnabled;
    if (oCtl) oCtl.style.display = s.textOutlineEnabled ? 'block' : 'none';
    if (oCol) oCol.value = s.textOutlineColor || '#000000';
    if (oW) oW.value = s.textOutlineWidth;
    if (oWV) oWV.textContent = `${s.textOutlineWidth}px`;

    applyFptMenuTransparency(s);
}

// ── Контур тексту ───────────────────────────────────────────────────────────
// Обводит все буквы на странице контуром заданного цвета/толщины (text-shadow в
// 4 стороны - надёжнее, чем -webkit-text-stroke, и не «съедает» сам глиф).
async function applyFptTextOutline(override) {
    let s = override;
    if (!s) {
        const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
        s = { ...DEFAULT_THEME, ...fpToolsTheme };
    }
    const STYLE_ID = 'fpt-text-outline-style';
    let styleEl = document.getElementById(STYLE_ID);

    // menuTransparent в override может быть устаревшим (снимок на момент инициализации).
    // Берём актуальное состояние из живого чекбокса, если он есть.
    const liveTranspEl = document.getElementById('fptMenuTransparentEnabled');
    const menuTransparent = liveTranspEl ? liveTranspEl.checked : !!s.menuTransparent;

    // Контур работает ТОЛЬКО в меню FP Tools и ТОЛЬКО когда включено прозрачное меню.
    if (!s.textOutlineEnabled || !menuTransparent) {
        if (styleEl) styleEl.remove();
        return;
    }
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        document.head.appendChild(styleEl);
    }
    const w = Math.max(0, parseFloat(s.textOutlineWidth) || 0);
    const c = s.textOutlineColor || '#000000';
    if (w <= 0) { if (styleEl) styleEl.textContent = ''; return; }
    // Надёжный контур через text-shadow в 8 направлений - рендерится всегда,
    // в отличие от -webkit-text-stroke (который местами не виден). Шаг = ширина.
    const o = w.toFixed(2);
    const shadow = [
        `${o}px 0 0 ${c}`, `-${o}px 0 0 ${c}`, `0 ${o}px 0 ${c}`, `0 -${o}px 0 ${c}`,
        `${o}px ${o}px 0 ${c}`, `-${o}px -${o}px 0 ${c}`, `${o}px -${o}px 0 ${c}`, `-${o}px ${o}px 0 ${c}`
    ].join(', ');
    styleEl.textContent = `
        .fp-tools-popup h1, .fp-tools-popup h2, .fp-tools-popup h3, .fp-tools-popup h4,
        .fp-tools-popup h5, .fp-tools-popup p, .fp-tools-popup span:not(.material-symbols-rounded):not(.material-icons):not(.nav-icon),
        .fp-tools-popup label, .fp-tools-popup a, .fp-tools-popup li, .fp-tools-popup small,
        .fp-tools-popup .range-label, .fp-tools-popup b, .fp-tools-popup strong, .fp-tools-popup code {
            text-shadow: ${shadow} !important;
        }
        /* у инпутов/иконок контур не нужен */
        .fp-tools-popup input, .fp-tools-popup textarea, .fp-tools-popup select,
        .fp-tools-popup .material-symbols-rounded, .fp-tools-popup .material-icons,
        .fp-tools-popup .nav-icon {
            text-shadow: none !important;
        }
    `;
}

async function setupFptTextOutline() {
    const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
    const s = { ...DEFAULT_THEME, ...fpToolsTheme };

    const enabled  = document.getElementById('fptTextOutlineEnabled');
    const controls = document.getElementById('fptTextOutlineControls');
    const color    = document.getElementById('fptTextOutlineColor');
    const width    = document.getElementById('fptTextOutlineWidth');
    const widthVal = document.getElementById('fptTextOutlineWidthValue');
    if (!enabled) return;

    enabled.checked = !!s.textOutlineEnabled;
    if (controls) controls.style.display = s.textOutlineEnabled ? 'block' : 'none';
    if (color) color.value = s.textOutlineColor || '#000000';
    if (width) width.value = s.textOutlineWidth;
    if (widthVal) widthVal.textContent = `${s.textOutlineWidth}px`;

    applyFptTextOutline(s);

    const read = () => ({
        textOutlineEnabled: !!enabled.checked,
        textOutlineColor: (color && color.value) || '#000000',
        textOutlineWidth: width ? parseFloat(width.value) : 1
    });
    const save = async () => {
        const { fpToolsTheme = {} } = await chrome.storage.local.get('fpToolsTheme');
        await chrome.storage.local.set({ fpToolsTheme: { ...DEFAULT_THEME, ...fpToolsTheme, ...read() } });
    };

    enabled.addEventListener('change', (e) => {
        if (controls) controls.style.display = e.target.checked ? 'block' : 'none';
        applyFptTextOutline({ ...DEFAULT_THEME, ...s, ...read() }); save();
    });
    color?.addEventListener('input', () => applyFptTextOutline({ ...DEFAULT_THEME, ...s, ...read() }));
    color?.addEventListener('change', save);
    width?.addEventListener('input', (e) => {
        if (widthVal) widthVal.textContent = `${e.target.value}px`;
        applyFptTextOutline({ ...DEFAULT_THEME, ...s, ...read() });
    });
    width?.addEventListener('change', save);
}
// Вкладка, открытая в фоне (колёсиком мыши), могла остаться без стилей темы:
// при возврате на неё проверяем, что тема на месте, и при необходимости ставим заново.
async function fptEnsureThemeApplied() {
    try {
        const { enableCustomTheme = false } = await chrome.storage.local.get('enableCustomTheme');
        const el = document.getElementById('fp-tools-custom-theme');
        const on = document.documentElement.classList.contains('fpt-custom-theme-on');
        if (enableCustomTheme ? (!el || !el.textContent.trim() || !on) : (el || on)) await applyCustomTheme();
        const hide = document.getElementById('fp-tools-flash-hide-style');
        if (hide && !document.hidden) hide.remove();
        if (typeof fptApplyThemeVars === 'function') fptApplyThemeVars();
    } catch (_) {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) fptEnsureThemeApplied(); });
window.addEventListener('pageshow', fptEnsureThemeApplied);
window.addEventListener('load', () => setTimeout(fptEnsureThemeApplied, 300), { once: true });
