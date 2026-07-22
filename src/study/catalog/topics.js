export const TOPIC_CATALOG_VERSION = 1;

function topic(key, subjectKey, title, order, estimatedMinutes, prerequisiteTopicKeys, difficulty, learningObjectives, practiceSuggestions = []) {
  return { key, subjectKey, title, order, estimatedMinutes, prerequisiteTopicKeys, difficulty, learningObjectives, practiceSuggestions };
}

export const TOPIC_CATALOG = Object.freeze([
  topic('pf_problem_solving', 'programming_fundamentals', 'Dekomposisi masalah dan pseudocode', 10, 90, [], 'beginner', ['Memecah masalah menjadi langkah terukur', 'Menulis pseudocode yang dapat ditelusuri']),
  topic('pf_control_flow', 'programming_fundamentals', 'Variabel dan control flow', 20, 120, ['pf_problem_solving'], 'beginner', ['Menggunakan kondisi dan perulangan'], ['Buat program menu sederhana']),
  topic('pf_functions', 'programming_fundamentals', 'Fungsi dan modularitas', 30, 120, ['pf_control_flow'], 'beginner', ['Memisahkan tanggung jawab ke fungsi']),
  topic('pf_data_collections', 'programming_fundamentals', 'Koleksi data dasar', 40, 150, ['pf_functions'], 'intermediate', ['Memilih dan mengolah koleksi sederhana']),
  topic('ds_complexity', 'data_structures', 'Kompleksitas operasi', 10, 120, [], 'beginner', ['Membandingkan biaya waktu dan ruang']),
  topic('ds_linear', 'data_structures', 'Array, linked list, stack, dan queue', 20, 180, ['ds_complexity'], 'intermediate', ['Menjelaskan trade-off struktur linear']),
  topic('ds_trees', 'data_structures', 'Tree dan traversal', 30, 180, ['ds_linear'], 'intermediate', ['Melakukan traversal tree']),
  topic('ds_hashing', 'data_structures', 'Hash table', 40, 150, ['ds_linear'], 'intermediate', ['Menjelaskan collision dan strategi penanganannya']),
  topic('algo_analysis', 'algorithms', 'Analisis algoritma', 10, 150, [], 'intermediate', ['Mengestimasi kompleksitas asimtotik']),
  topic('algo_divide_conquer', 'algorithms', 'Divide and conquer', 20, 180, ['algo_analysis'], 'intermediate', ['Merancang recurrence sederhana']),
  topic('algo_greedy', 'algorithms', 'Greedy algorithms', 30, 180, ['algo_analysis'], 'intermediate', ['Menguji sifat greedy-choice']),
  topic('algo_dynamic_programming', 'algorithms', 'Dynamic programming', 40, 240, ['algo_divide_conquer'], 'advanced', ['Menentukan state dan transition']),
  topic('db_relational_model', 'databases', 'Model relasional dan ERD', 10, 150, [], 'beginner', ['Memetakan entitas dan relasi']),
  topic('db_sql', 'databases', 'SQL query dasar dan join', 20, 210, ['db_relational_model'], 'beginner', ['Menulis query filter, agregasi, dan join']),
  topic('db_normalization', 'databases', 'Normalisasi skema', 30, 150, ['db_relational_model'], 'intermediate', ['Mengidentifikasi dependency dan anomali']),
  topic('db_transactions', 'databases', 'Transaction dan concurrency', 40, 180, ['db_sql'], 'advanced', ['Menjelaskan ACID dan isolation']),
  topic('stats_probability', 'statistics', 'Dasar probabilitas', 10, 180, [], 'beginner', ['Menggunakan aturan probabilitas']),
  topic('stats_distributions', 'statistics', 'Distribusi acak', 20, 180, ['stats_probability'], 'intermediate', ['Memilih distribusi yang sesuai']),
  topic('stats_estimation', 'statistics', 'Estimasi dan confidence interval', 30, 210, ['stats_distributions'], 'intermediate', ['Menginterpretasi confidence interval']),
  topic('stats_hypothesis', 'statistics', 'Uji hipotesis', 40, 210, ['stats_estimation'], 'intermediate', ['Menjelaskan p-value dan error pengujian']),
  topic('la_vectors', 'linear_algebra', 'Vektor dan operasi matriks', 10, 180, [], 'beginner', ['Menghitung operasi vektor dan matriks']),
  topic('la_linear_systems', 'linear_algebra', 'Sistem persamaan linear', 20, 210, ['la_vectors'], 'intermediate', ['Menyelesaikan sistem dengan eliminasi']),
  topic('la_transformations', 'linear_algebra', 'Transformasi linear', 30, 180, ['la_linear_systems'], 'intermediate', ['Menghubungkan matriks dan transformasi']),
  topic('la_eigen', 'linear_algebra', 'Eigenvalue dan eigenvector', 40, 240, ['la_transformations'], 'advanced', ['Menginterpretasi eigendecomposition']),
  topic('os_processes', 'operating_systems', 'Proses dan thread', 10, 150, [], 'intermediate', ['Membedakan proses dan thread']),
  topic('os_scheduling', 'operating_systems', 'CPU scheduling', 20, 180, ['os_processes'], 'intermediate', ['Membandingkan algoritma scheduling']),
  topic('os_memory', 'operating_systems', 'Virtual memory', 30, 210, ['os_processes'], 'advanced', ['Menjelaskan paging dan locality']),
  topic('os_concurrency', 'operating_systems', 'Concurrency dan synchronization', 40, 240, ['os_processes'], 'advanced', ['Mengenali race condition dan deadlock']),
  topic('net_layers', 'computer_networks', 'Layer dan encapsulation', 10, 150, [], 'beginner', ['Menjelaskan aliran data lintas layer']),
  topic('net_transport', 'computer_networks', 'TCP, UDP, dan reliability', 20, 210, ['net_layers'], 'intermediate', ['Membandingkan layanan transport']),
  topic('net_routing', 'computer_networks', 'IP dan routing', 30, 210, ['net_layers'], 'intermediate', ['Menjelaskan forwarding dan routing']),
  topic('net_application', 'computer_networks', 'Protokol aplikasi dan DNS', 40, 180, ['net_transport'], 'intermediate', ['Menelusuri request aplikasi']),
  topic('se_requirements', 'software_engineering', 'Kebutuhan perangkat lunak', 10, 150, [], 'beginner', ['Menulis kebutuhan yang dapat diverifikasi']),
  topic('se_design', 'software_engineering', 'Desain modular', 20, 180, ['se_requirements'], 'intermediate', ['Mengevaluasi cohesion dan coupling']),
  topic('se_testing', 'software_engineering', 'Strategi pengujian', 30, 180, ['se_design'], 'intermediate', ['Memilih level dan jenis pengujian']),
  topic('se_delivery', 'software_engineering', 'Version control dan delivery', 40, 150, ['se_testing'], 'intermediate', ['Merancang alur perubahan yang dapat diaudit']),
  topic('ml_foundations', 'machine_learning', 'Problem framing dan data', 10, 180, [], 'beginner', ['Membedakan task dan target ML']),
  topic('ml_supervised', 'machine_learning', 'Supervised learning', 20, 240, ['ml_foundations'], 'intermediate', ['Melatih model klasifikasi atau regresi']),
  topic('ml_evaluation', 'machine_learning', 'Evaluasi dan generalisasi', 30, 210, ['ml_supervised'], 'intermediate', ['Memilih split dan metrik']),
  topic('ml_unsupervised', 'machine_learning', 'Unsupervised learning', 40, 210, ['ml_foundations'], 'intermediate', ['Menjelaskan clustering dan reduksi dimensi']),
  topic('web_html_css', 'web_development', 'HTML semantik dan CSS', 10, 180, [], 'beginner', ['Membangun struktur halaman responsif']),
  topic('web_javascript', 'web_development', 'JavaScript di browser', 20, 240, ['web_html_css'], 'intermediate', ['Mengelola state dan event DOM']),
  topic('web_http', 'web_development', 'HTTP dan API web', 30, 180, ['web_javascript'], 'intermediate', ['Menjelaskan request, response, dan status']),
  topic('web_accessibility_security', 'web_development', 'Aksesibilitas dan keamanan dasar', 40, 180, ['web_http'], 'intermediate', ['Menerapkan prinsip aksesibilitas dan input safety']),
]);

export function getCatalogTopics(subjectKey) {
  return TOPIC_CATALOG.filter((entry) => entry.subjectKey === subjectKey).sort((a, b) => a.order - b.order);
}

export function getCatalogTopic(key) {
  return TOPIC_CATALOG.find((entry) => entry.key === key) ?? null;
}
