// 화면을 그리기 전에 밝기를 정해서, 어두운 화면으로 볼 때 흰 화면이 번쩍이지 않게 한다.
document.documentElement.dataset.theme = localStorage.getItem('theme') ?? 'light';
