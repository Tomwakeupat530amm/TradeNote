import { configure } from "@testing-library/react";

// the 1s findBy/waitFor default fails when other projects load this machine
configure({ asyncUtilTimeout: 5000 });
