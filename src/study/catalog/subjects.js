export const SUBJECT_CATALOG_VERSION = 1;

export const SUBJECT_CATALOG = Object.freeze([
  {
    key: 'programming_fundamentals',
    names: ['Programming Fundamentals', 'Dasar-Dasar Pemrograman'],
    aliases: ['Pemrograman Dasar', 'DDP', 'DDP 1', 'DDP 2', 'Pemrograman Dasar II'],
    domain: 'programming',
    description: 'Fondasi pemecahan masalah dan pemrograman terstruktur.',
    topicKeys: ['pf_problem_solving', 'pf_control_flow', 'pf_functions', 'pf_data_collections'],
  },
  {
    key: 'data_structures',
    names: ['Data Structures', 'Struktur Data'],
    aliases: ['Struktur Data dan Algoritma', 'SDA'],
    domain: 'programming',
    description: 'Representasi data dan trade-off operasi dasar.',
    topicKeys: ['ds_complexity', 'ds_linear', 'ds_trees', 'ds_hashing'],
  },
  {
    key: 'algorithms',
    names: ['Algorithms', 'Algoritma'],
    aliases: ['Desain dan Analisis Algoritma', 'DAA'],
    domain: 'programming',
    description: 'Perancangan, pembuktian, dan analisis algoritma.',
    topicKeys: ['algo_analysis', 'algo_divide_conquer', 'algo_greedy', 'algo_dynamic_programming'],
  },
  {
    key: 'databases',
    names: ['Databases', 'Basis Data'],
    aliases: ['Database', 'Sistem Basis Data', 'SBD'],
    domain: 'database',
    description: 'Pemodelan, query, dan pengelolaan data relasional.',
    topicKeys: ['db_relational_model', 'db_sql', 'db_normalization', 'db_transactions'],
  },
  {
    key: 'statistics',
    names: ['Statistics', 'Statistika'],
    aliases: ['Probabilitas dan Statistika', 'Statistik'],
    domain: 'statistics',
    description: 'Probabilitas, inferensi, dan interpretasi data.',
    topicKeys: ['stats_probability', 'stats_distributions', 'stats_estimation', 'stats_hypothesis'],
  },
  {
    key: 'linear_algebra',
    names: ['Linear Algebra', 'Aljabar Linear'],
    aliases: ['Aljabar Linier', 'Matriks dan Aljabar Linear'],
    domain: 'mathematics',
    description: 'Vektor, matriks, transformasi, dan dekomposisi.',
    topicKeys: ['la_vectors', 'la_linear_systems', 'la_transformations', 'la_eigen'],
  },
  {
    key: 'operating_systems',
    names: ['Operating Systems', 'Sistem Operasi'],
    aliases: ['OS', 'Sistim Operasi'],
    domain: 'systems',
    description: 'Proses, memori, penyimpanan, dan konkurensi.',
    topicKeys: ['os_processes', 'os_scheduling', 'os_memory', 'os_concurrency'],
  },
  {
    key: 'computer_networks',
    names: ['Computer Networks', 'Jaringan Komputer'],
    aliases: ['Jaringan', 'Komunikasi Data dan Jaringan Komputer'],
    domain: 'systems',
    description: 'Layer jaringan, protokol, routing, dan aplikasi.',
    topicKeys: ['net_layers', 'net_transport', 'net_routing', 'net_application'],
  },
  {
    key: 'software_engineering',
    names: ['Software Engineering', 'Rekayasa Perangkat Lunak'],
    aliases: ['RPL', 'Pengembangan Perangkat Lunak'],
    domain: 'software_engineering',
    description: 'Analisis kebutuhan, desain, pengujian, dan delivery.',
    topicKeys: ['se_requirements', 'se_design', 'se_testing', 'se_delivery'],
  },
  {
    key: 'machine_learning',
    names: ['Machine Learning', 'Pembelajaran Mesin'],
    aliases: ['ML', 'Pembelajaran Automatis'],
    domain: 'ai',
    description: 'Pemodelan prediktif, evaluasi, dan generalisasi.',
    topicKeys: ['ml_foundations', 'ml_supervised', 'ml_evaluation', 'ml_unsupervised'],
  },
  {
    key: 'web_development',
    names: ['Web Development', 'Pengembangan Web'],
    aliases: ['Pemrograman Web', 'Web Programming'],
    domain: 'software_engineering',
    description: 'Fondasi frontend, HTTP, API, dan keamanan web.',
    topicKeys: ['web_html_css', 'web_javascript', 'web_http', 'web_accessibility_security'],
  },
]);

export function getCatalogSubject(key) {
  return SUBJECT_CATALOG.find((subject) => subject.key === key) ?? null;
}
